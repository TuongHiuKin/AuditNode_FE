import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CreateDatacenterModal } from "@/features/inventory/components/CreateDatacenterModal";
import { SlidePanel } from "@/shared/ui/SlidePanel";

/**
 * The close button of a dialog, drawer or panel is icon-only, so its accessible name is the only
 * thing a screen reader or `getByRole("button", { name })` has to go on. Every one of them is
 * named "Close".
 */
describe("close buttons of dialogs and drawers", () => {
  it("names the Add Datacenter dialog's close button Close", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <CreateDatacenterModal onClose={vi.fn()} onSuccess={vi.fn()} />
      </QueryClientProvider>,
    );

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
