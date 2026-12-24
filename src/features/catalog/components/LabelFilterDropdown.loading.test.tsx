import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LabelFilterDropdown } from "@/features/catalog/components/LabelFilterDropdown";
import apiClient from "@/shared/api/client";
import { CatalogAccessProvider, useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";

/**
 * Review point 1: the dropdown reads its labels through the catalog query, so a failed read says
 * so with a retry, a pending read shows a loading line, and an answer for the previous view does
 * not land in the list of the new view.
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

const envProd = { ...access, id: "lbl-env-prod", key: "env", value: "prod", kind: "business", isProtected: false };
const teamWorkspace = { ...access, id: "lbl-team-b", key: "team", value: "workspace_b", kind: "business", isProtected: false };

const pageOf = (items: unknown[]) => ({ data: { items, nextCursor: null, hasNextPage: false } });

function optionButton(pattern: RegExp): HTMLElement | undefined {
  return screen
    .getAllByRole("button")
    .find((button) => pattern.test((button.textContent ?? "").replace(/\s+/g, " ")));
}

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
}

function ScopeSwitch() {
  const catalog = useCatalogAccess();
  return <button onClick={() => catalog.selectView("shared")}>Shared scope</button>;
}

describe("LabelFilterDropdown loading and errors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows an error line with Try again when the labels read fails, and lists them on retry", async () => {
    vi.mocked(apiClient.get)
      .mockRejectedValueOnce(new Error("Request failed with status code 500"))
      .mockResolvedValueOnce(pageOf([envProd]) as never);

    render(
      <QueryClientProvider client={newClient()}>
        <LabelFilterDropdown selectedKeys={[]} onChange={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByText("Labels").closest("button")!);
    expect(await screen.findByText(/Labels could not be loaded\./)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(optionButton(/env:\s*prod/i)).toBeDefined());
    expect(screen.queryByText(/Labels could not be loaded\./)).toBeNull();
  });

  it("shows a loading line while the labels read is in flight", async () => {
    vi.mocked(apiClient.get).mockImplementation(() => new Promise(() => {}) as never);

    render(
      <QueryClientProvider client={newClient()}>
        <LabelFilterDropdown selectedKeys={[]} onChange={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByText("Labels").closest("button")!);
    await waitFor(() => expect(screen.getByPlaceholderText("Search labels...")).toBeDefined());
    expect(screen.getByText(/Loading labels/i)).toBeDefined();
    expect(screen.queryByText("No labels found")).toBeNull();
  });

  it("does not show a page of the old view that arrives after the switch", async () => {
    let resolveOld!: (value: unknown) => void;
    const oldPage = new Promise((resolve) => { resolveOld = resolve; });
    vi.mocked(apiClient.get)
      .mockReturnValueOnce(oldPage as never)
      .mockResolvedValueOnce(pageOf([teamWorkspace]) as never);

    render(
      <QueryClientProvider client={newClient()}>
        <CatalogAccessProvider principalId="user-1">
          <ScopeSwitch />
          <LabelFilterDropdown selectedKeys={[]} onChange={vi.fn()} />
        </CatalogAccessProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(apiClient.get).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText("Shared scope"));
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByText("Labels").closest("button")!);
    await waitFor(() => expect(optionButton(/team:\s*workspace_b/i)).toBeDefined());

    await act(async () => {
      resolveOld(pageOf([envProd]));
      await Promise.resolve();
    });

    await waitFor(() => expect(apiClient.get).toHaveBeenCalledTimes(2));
    expect(optionButton(/team:\s*workspace_b/i)).toBeDefined();
    expect(optionButton(/env:\s*prod/i), "a page of the old view must not be appended to the new list").toBeUndefined();
  });
});
