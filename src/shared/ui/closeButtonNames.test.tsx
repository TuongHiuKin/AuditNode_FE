import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import apiClient from "@/shared/api/client";
import { CreateDatacenterModal } from "@/features/inventory/components/CreateDatacenterModal";
import { RegisterModal } from "@/features/inventory/components/RegisterModal";
import { SlidePanel } from "@/shared/ui/SlidePanel";

/**
 * The close button of a dialog, drawer or panel is icon-only, so its accessible name is the only
 * thing a screen reader or `getByRole("button", { name })` has to go on. Every one of them is
 * named "Close".
 */
function renderInQueryClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("close buttons of dialogs and drawers", () => {
  it("names the Add Datacenter dialog's close button Close", () => {
    renderInQueryClient(<CreateDatacenterModal onClose={vi.fn()} onSuccess={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("names the Register Entity dialog's close button Close", () => {
    vi.spyOn(apiClient, "get").mockResolvedValue({ data: { items: [], nextCursor: null, hasNextPage: false } });
    renderInQueryClient(<RegisterModal onClose={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("names the slide panel's close button Close", () => {
    render(
      <SlidePanel isOpen onClose={vi.fn()} title="Server details">
        <p>body</p>
      </SlidePanel>,
    );

    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });
});
