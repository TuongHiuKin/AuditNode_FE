import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InventoryLayout, useInventoryContext } from "@/app/pages/InventoryLayout";
import { CatalogAccessProvider, useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";

/**
 * Review point 6: a changed label filter changes the rows on screen, so the previous selection
 * does not stay selected for an export.
 */

vi.mock("@/app/hooks/useHeader", () => ({
  useHeader: () => ({ setHeader: vi.fn() }),
}));

function Probe() {
  const { selectedIds, onSelectRow } = useInventoryContext();
  const { filters, setFilters } = useCatalogAccess();
  return (
    <>
      <button onClick={() => onSelectRow("srv-1")}>select srv-1</button>
      <button onClick={() => setFilters({ labelIds: ["lbl-env-prod"] })}>apply label</button>
      <span data-testid="selected">{selectedIds.join(",")}</span>
      <span data-testid="filters">{filters.labelIds.join(",")}</span>
    </>
  );
}

describe("InventoryLayout selection under a label filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("clears the selected rows when the label filter changes", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/inventory/servers"]}>
          <CatalogAccessProvider principalId="user-1">
            <Routes>
              <Route element={<InventoryLayout />}>
                <Route path="/inventory/servers" element={<Probe />} />
              </Route>
            </Routes>
          </CatalogAccessProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByText("select srv-1"));
    expect(screen.getByTestId("selected").textContent).toBe("srv-1");

    fireEvent.click(screen.getByText("apply label"));
    await waitFor(() => expect(screen.getByTestId("filters").textContent).toBe("lbl-env-prod"));
    await waitFor(() => expect(screen.getByTestId("selected").textContent, "rows no longer shown must not stay selected").toBe(""));
  });
});
