import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LabelFilterDropdown } from "@/features/catalog/components/LabelFilterDropdown";
import apiClient from "@/shared/api/client";

/**
 * Review point 5: a chosen label id that is not in the loaded pages (page 2, or removed
 * meanwhile) still counts and can be taken off with Clear.
 */

vi.mock("@/shared/api/client", () => ({ default: { get: vi.fn() } }));

const access = {
  ownerUserId: "owner-1",
  effectivePermission: "owner" as const,
  sharedLabelIds: [],
  capabilities: {
    canRead: true,
    canEditProperties: true,
    canCreate: true,
    canDelete: true,
    canChangeLabels: true,
    canChangeOwner: true,
    canManageGrants: true,
  },
};

const envStaging = { ...access, id: "lbl-env-staging", key: "env", value: "staging", kind: "business", isProtected: false };

describe("LabelFilterDropdown with an unseen chosen label", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { items: [envStaging], nextCursor: null, hasNextPage: false },
    });
  });

  it("keeps the count right and clears an id that is not in the loaded page", async () => {
    const onChange = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <LabelFilterDropdown selectedKeys={["lbl-from-page-2"]} onChange={onChange} />
      </QueryClientProvider>,
    );

    expect(screen.getByText("1")).toBeDefined();
    fireEvent.click(screen.getByText("Labels").closest("button")!);
    await waitFor(() => expect(screen.getByPlaceholderText("Search labels...")).toBeDefined());

    fireEvent.click(await screen.findByRole("button", { name: "Clear labels" }));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
