import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import UniversalSearch from "@/shared/ui/UniversalSearch";
import apiClient from "@/shared/api/client";
import { CatalogAccessProvider, useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";

/**
 * Review point 4: picking a label beside a typed search text keeps the text; a view or owner
 * change still clears it.
 */

vi.mock("@/shared/api/client", () => ({ default: { get: vi.fn() } }));

const LABEL_ENV_PROD = "11111111-1111-4111-8111-111111111111";

function SearchHarness() {
  const [value, setValue] = useState("");
  const catalog = useCatalogAccess();
  return (
    <>
      <UniversalSearch value={value} onChange={setValue} onSelectResult={vi.fn()} placeholder="Search servers & apps..." />
      <span data-testid="label-ids">{catalog.filters.labelIds.join(",")}</span>
      <span data-testid="view">{catalog.view}</span>
      <button onClick={() => catalog.setFilters({ labelIds: [LABEL_ENV_PROD] })}>apply label</button>
      <button onClick={() => catalog.selectView("shared")}>Shared scope</button>
    </>
  );
}

describe("UniversalSearch beside the label filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockResolvedValue({ data: [] });
  });

  it("keeps the typed search text when a label is chosen after typing", async () => {
    render(
      <CatalogAccessProvider principalId="user-1">
        <SearchHarness />
      </CatalogAccessProvider>,
    );

    fireEvent.change(screen.getByPlaceholderText(/search servers & apps/i), { target: { value: "web" } });
    expect(screen.getByDisplayValue("web")).toBeDefined();

    fireEvent.click(screen.getByText("apply label"));
    await waitFor(() => expect(screen.getByTestId("label-ids").textContent).toBe(LABEL_ENV_PROD));

    expect(screen.queryByText("apply label")).toBeDefined();
    expect(screen.getByDisplayValue("web"), "choosing a label must not empty the search text").toBeDefined();
  });

  it("still clears the search text when the catalog view changes", async () => {
    render(
      <CatalogAccessProvider principalId="user-1">
        <SearchHarness />
      </CatalogAccessProvider>,
    );

    fireEvent.change(screen.getByPlaceholderText(/search servers & apps/i), { target: { value: "web" } });
    fireEvent.click(screen.getByText("Shared scope"));

    await waitFor(() => expect(screen.getByTestId("view").textContent).toBe("shared"));
    await waitFor(() => expect(screen.queryByDisplayValue("web")).toBeNull());
  });
});
