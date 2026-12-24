import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import UniversalSearch from "@/shared/ui/UniversalSearch";
import apiClient from "@/shared/api/client";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";

/**
 * Review point 3: the header search box looks through everything, so it carries no label filter
 * even while the catalog tables are narrowed by one.
 */

vi.mock("@/shared/api/client", () => ({ default: { get: vi.fn() } }));

const LABEL_ENV_PROD = "11111111-1111-4111-8111-111111111111";

function SearchHarness() {
  const [value, setValue] = useState("");
  return <UniversalSearch value={value} onChange={setValue} onSelectResult={vi.fn()} placeholder="Search servers & apps..." />;
}

describe("UniversalSearch and the label filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockResolvedValue({ data: [] });
  });

  it("sends no label filter on the search request while table labels are chosen", async () => {
    render(
      <CatalogAccessProvider principalId="user-1" initialFilters={{ ownerUserId: null, labelIds: [LABEL_ENV_PROD] }}>
        <SearchHarness />
      </CatalogAccessProvider>,
    );

    fireEvent.change(screen.getByPlaceholderText(/search servers & apps/i), { target: { value: "alpha" } });

    await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith("/api/v1/search", expect.anything()), { timeout: 1500 });
    const [, config] = vi.mocked(apiClient.get).mock.calls.find(([url]) => url === "/api/v1/search") as [string, { params?: Record<string, unknown> }];
    expect(config.params).toBeDefined();
    expect(config.params?.labelKey).toBeUndefined();
    expect(config.params?.labelValue).toBeUndefined();
    expect(config.params?.labelIds).toBeUndefined();
    expect(config.params?.q).toBe("alpha");
  });
});
