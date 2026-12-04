import { describe, expect, it, vi } from "vitest";
import type { AxiosInstance } from "axios";
import { fetchAllPages, unwrapList } from "@/shared/api/pagedList";

function clientWithPages(pages: Array<{ items: unknown[]; nextCursor?: string | null }>) {
  const get = vi.fn();
  pages.forEach((page, index) => {
    get.mockResolvedValueOnce({ data: { ...page, nextCursor: page.nextCursor ?? null } });
    void index;
  });
  return { client: { get } as unknown as AxiosInstance, get };
}

describe("unwrapList", () => {
  it("reads items from a paged envelope", () => {
    expect(unwrapList<number>({ items: [1, 2], nextCursor: null })).toEqual([1, 2]);
  });

  it("reads a bare array", () => {
    expect(unwrapList<number>([3, 4])).toEqual([3, 4]);
  });

  it("reads a data array wrapper", () => {
    expect(unwrapList<number>({ data: [5] })).toEqual([5]);
  });

  it("reads items nested under data", () => {
    expect(unwrapList<number>({ data: { items: [6], nextCursor: null } })).toEqual([6]);
  });

  it("returns nothing for an unexpected shape instead of throwing", () => {
    expect(unwrapList<number>({ unrelated: true })).toEqual([]);
    expect(unwrapList<number>(null)).toEqual([]);
  });
});

describe("fetchAllPages", () => {
  it("walks every page until the server stops returning a cursor", async () => {
    const { client, get } = clientWithPages([
      { items: [1, 2], nextCursor: "c1" },
      { items: [3, 4], nextCursor: "c2" },
      { items: [5], nextCursor: null },
    ]);

    await expect(fetchAllPages<number>(client, "/api/v1/servers")).resolves.toEqual([1, 2, 3, 4, 5]);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("collects more than one page of a catalog larger than the default page size", async () => {
    // 250 rows is five pages at limit 50; the point is that a single request would have shown 25.
    const pages = Array.from({ length: 5 }, (_, page) => ({
      items: Array.from({ length: 50 }, (_, row) => page * 50 + row),
      nextCursor: page === 4 ? null : `cursor-${page}`,
    }));
    const { client } = clientWithPages(pages);

    const rows = await fetchAllPages<number>(client, "/api/v1/servers", { limit: 50 });

    expect(rows).toHaveLength(250);
    expect(rows[249]).toBe(249);
  });

  it("passes the caller's filters on every page", async () => {
    const { client, get } = clientWithPages([
      { items: [1], nextCursor: "c1" },
      { items: [2], nextCursor: null },
    ]);

    await fetchAllPages<number>(client, "/api/v1/applications", { params: { view: "mine" } });

    expect(get.mock.calls[0][1].params).toMatchObject({ view: "mine", limit: 100 });
    expect(get.mock.calls[1][1].params).toMatchObject({ view: "mine", cursor: "c1" });
  });

  it("stops after one request when there is no cursor", async () => {
    const { client, get } = clientWithPages([{ items: [1], nextCursor: null }]);

    await fetchAllPages<number>(client, "/api/v1/servers");

    expect(get).toHaveBeenCalledTimes(1);
  });

  it("bounds the walk so a cursor loop cannot hang the caller", async () => {
    // Server keeps returning a cursor; the cap must end it rather than loop forever.
    const get = vi.fn().mockResolvedValue({ data: { items: [1], nextCursor: "always" } });
    const client = { get } as unknown as AxiosInstance;

    const rows = await fetchAllPages<number>(client, "/api/v1/servers");

    expect(get).toHaveBeenCalledTimes(100);
    expect(rows).toHaveLength(100);
  });
});
