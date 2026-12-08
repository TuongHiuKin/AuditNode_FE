import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { InventoryLayout } from "@/app/pages/InventoryLayout";

vi.mock("@/app/hooks/useHeader", () => ({
  useHeader: () => ({
    setHeader: vi.fn(),
  }),
}));

const createTestQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
    },
  },
});

describe("InventoryLayout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders navigation tabs correctly", () => {
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter initialEntries={["/inventory/servers"]}>
            <InventoryLayout />
          </MemoryRouter>
        
      </QueryClientProvider>
    );

    expect(screen.getByText("Servers")).toBeDefined();
    expect(screen.getByText("Applications")).toBeDefined();
  });

  it("opens the lazily loaded bulk import modal when clicking bulk import button", async () => {
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter initialEntries={["/inventory/servers"]}>
            <InventoryLayout />
          </MemoryRouter>
        
      </QueryClientProvider>
    );

    const bulkImportBtn = screen.getByText("Import");
    fireEvent.click(bulkImportBtn);

    expect(await screen.findByText("Iterative Bulk Import", {}, { timeout: 5000 })).toBeDefined();
  });

  it("toggles export view dropdown", () => {
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter initialEntries={["/inventory/servers"]}>
            <InventoryLayout />
          </MemoryRouter>
        
      </QueryClientProvider>
    );

    const exportBtn = screen.getByText("Export");
    fireEvent.click(exportBtn);

    expect(screen.getByText("Selective Excel Export (.xlsx)")).toBeDefined();
    expect(screen.getByText("Selective Raw Data (.csv)")).toBeDefined();

    // Click outside or click again to close (clicking again here)
    fireEvent.click(exportBtn);
    expect(screen.queryByText("Selective Excel Export (.xlsx)")).toBeNull();
  });
});



describe("selective export request parameters", () => {
  it("keeps every selected id and the view when building axios params", async () => {
    const { buildExportParams } = await import("@/shared/utils/inventoryExport");
    const params = buildExportParams(["id-a", "id-b"], "mine");

    // The API reads repeated `ids` keys; spreading a URLSearchParams object drops them all.
    expect(params.toString()).toBe("ids=id-a&ids=id-b&view=mine");
  });
});
