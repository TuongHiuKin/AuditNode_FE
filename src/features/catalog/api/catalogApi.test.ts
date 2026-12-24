import { afterEach, describe, expect, it, vi } from "vitest";
import apiClient from "@/shared/api/client";
import { fetchCatalogPage } from "@/features/catalog/api/catalogApi";

// Two labels that share the value "prod" and differ only by key; the filter travels as ids.
const LABEL_ENV_PROD = "11111111-1111-4111-8111-111111111111";
const LABEL_TIER_PROD = "22222222-2222-4222-8222-222222222222";

type GetConfig = { params?: unknown; paramsSerializer?: unknown };
type GetCall = [string, GetConfig];

/** The list request; `labelIds` is added to `CatalogPageRequest` by FE-228. */
type PageRequestWithLabels = Parameters<typeof fetchCatalogPage>[1] & { labelIds?: string[] };
const requestWithLabels = (value: Record<string, unknown>) => value as unknown as PageRequestWithLabels;

/**
 * The query string the recorded call would put on the wire. `getUri` runs the call's own
 * `paramsSerializer`, so this reads the request the server receives instead of the shape the
 * client happens to hold.
 */
function sentQuery(call: GetCall): URLSearchParams {
  const [url, config] = call;
  const uri = apiClient.getUri({
    url,
    params: config.params as never,
    paramsSerializer: config.paramsSerializer as never,
  });
  return new URL(uri, "http://api.test").searchParams;
}

const emptyPage = { data: { items: [], nextCursor: null, hasNextPage: false } };

describe("catalogApi", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends the opaque cursor and marks catalog reads for shared-cache invalidation", async () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue(emptyPage);

    await fetchCatalogPage("applications", {
      view: "shared", cursor: "opaque", limit: 25, ownerUserId: "owner-a",
    });

    expect(get).toHaveBeenCalledWith("/api/v1/applications", expect.objectContaining({
      catalogRequest: true,
      params: expect.objectContaining({ view: "shared", cursor: "opaque", ownerUserId: "owner-a" }),
    }));
  });

  it.each(["servers", "applications"] as const)(
    "sends the chosen label ids as repeated labelIds query values for %s",
    async (resource) => {
      const get = vi.spyOn(apiClient, "get").mockResolvedValue(emptyPage);

      await fetchCatalogPage(resource, requestWithLabels({ view: "mine", labelIds: [LABEL_ENV_PROD, LABEL_TIER_PROD] }));

      const query = sentQuery(get.mock.calls[0] as GetCall);
      expect(query.getAll("labelIds").sort()).toEqual([LABEL_ENV_PROD, LABEL_TIER_PROD].sort());
      expect(
        [...query.keys()].filter((key) => key.startsWith("labelIds") && key !== "labelIds"),
        "labelIds must be repeated, not indexed or bracketed",
      ).toEqual([]);
      expect(query.has("labelKey")).toBe(false);
      expect(query.has("labelValue")).toBe(false);
    },
  );

  it("keeps the label ids on a later page request", async () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue(emptyPage);

    await fetchCatalogPage("servers", requestWithLabels({ view: "mine", cursor: "page-2", labelIds: [LABEL_TIER_PROD] }));

    const query = sentQuery(get.mock.calls[0] as GetCall);
    expect(query.get("cursor")).toBe("page-2");
    expect(query.getAll("labelIds")).toEqual([LABEL_TIER_PROD]);
  });

  it.each(["servers", "labels"] as const)("sends the owner filter for %s", async (resource) => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue(emptyPage);

    await fetchCatalogPage(resource, { view: "shared", ownerUserId: "owner-b" });

    const query = sentQuery(get.mock.calls[0] as GetCall);
    expect(query.get("ownerUserId")).toBe("owner-b");
    expect(query.has("labelKey")).toBe(false);
    expect(query.has("labelValue")).toBe(false);
  });
});
