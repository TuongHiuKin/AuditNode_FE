import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LabelFilterDropdown } from "@/features/catalog/components/LabelFilterDropdown";
import apiClient from "@/shared/api/client";
import { CatalogAccessProvider, useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";

vi.mock("@/shared/api/client", () => ({
  default: {
    get: vi.fn(),
  },
}));

const createTestQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      gcTime: 0,
    },
  },
});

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

// Two labels that share the value "prod" and differ only by key, each with its own id.
const LABEL_ENV_PROD = { ...access, id: "lbl-env-prod", key: "env", value: "prod", kind: "business", isProtected: false };
const LABEL_TIER_PROD = { ...access, id: "lbl-tier-prod", key: "tier", value: "prod", kind: "business", isProtected: false };
const LABEL_ENV_STAGING = { ...access, id: "lbl-env-staging", key: "env", value: "staging", kind: "business", isProtected: false };

const pageOf = (items: unknown[], overrides: { nextCursor?: string | null; hasNextPage?: boolean } = {}) => ({
  data: {
    items,
    nextCursor: overrides.nextCursor ?? null,
    hasNextPage: overrides.hasNextPage ?? false,
  },
});

const ENV_PROD_TEXT = /env:\s*prod/i;
const TIER_PROD_TEXT = /tier:\s*prod/i;

function optionButton(pattern: RegExp): HTMLElement | undefined {
  return screen
    .getAllByRole("button")
    .find((button) => pattern.test((button.textContent ?? "").replace(/\s+/g, " ")));
}

async function openDropdown() {
  const toggle = screen.getByText("Labels").closest("button");
  if (toggle) fireEvent.click(toggle);
  await waitFor(() => expect(screen.getByPlaceholderText("Search labels...")).toBeDefined());
  await waitFor(() => expect(optionButton(/:/)).toBeDefined());
}

describe("LabelFilterDropdown", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockResolvedValue(pageOf([LABEL_ENV_PROD, LABEL_TIER_PROD, LABEL_ENV_STAGING]));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const renderWithClient = (ui: React.ReactElement, client = createTestQueryClient()) => {
    return {
      ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>),
      client,
    };
  };

  it("renders correctly with default state", () => {
    renderWithClient(<LabelFilterDropdown selectedKeys={[]} onChange={vi.fn()} />);
    expect(screen.getByText("Labels")).toBeDefined();
  });

  it("toggles dropdown visibility", async () => {
    renderWithClient(<LabelFilterDropdown selectedKeys={[]} onChange={vi.fn()} />);

    const button = screen.getByText("Labels").closest("button");
    if (button) fireEvent.click(button);

    await waitFor(() => {
      expect(screen.getByPlaceholderText("Search labels...")).toBeDefined();
      expect(optionButton(/prod/i)).toBeDefined();
      expect(optionButton(/staging/i)).toBeDefined();
    });

    if (button) fireEvent.click(button);

    await waitFor(() => {
      expect(screen.queryByPlaceholderText("Search labels...")).toBeNull();
    });
  });

  it("lists two labels that share a value as separate entries by key and value, keyed by id", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    renderWithClient(<LabelFilterDropdown selectedKeys={[]} onChange={vi.fn()} />);
    await openDropdown();

    await waitFor(() => expect(optionButton(ENV_PROD_TEXT)).toBeDefined());
    expect(optionButton(TIER_PROD_TEXT)).toBeDefined();

    const duplicateKeyMessages = consoleError.mock.calls
      .map((args) => args.map((arg) => String(arg)).join(" "))
      .filter((line) => /same key|duplicate/i.test(line));
    expect(duplicateKeyMessages, "React keys must come from the label id, not from the shared value").toEqual([]);
  });

  it("selects a label by its id", async () => {
    const onChangeMock = vi.fn();
    renderWithClient(<LabelFilterDropdown selectedKeys={[]} onChange={onChangeMock} />);
    await openDropdown();

    const envProd = optionButton(ENV_PROD_TEXT);
    expect(envProd).toBeDefined();
    fireEvent.click(envProd!);

    expect(onChangeMock).toHaveBeenCalledWith(["lbl-env-prod"]);
  });

  it("treats a second label with the same value as its own choice", async () => {
    const onChangeMock = vi.fn();
    renderWithClient(<LabelFilterDropdown selectedKeys={["lbl-env-prod"]} onChange={onChangeMock} />);
    await openDropdown();

    const tierProd = optionButton(TIER_PROD_TEXT);
    expect(tierProd).toBeDefined();
    fireEvent.click(tierProd!);

    expect(onChangeMock).toHaveBeenCalledWith(["lbl-env-prod", "lbl-tier-prod"]);
  });

  it("unselects a label by its id", async () => {
    const onChangeMock = vi.fn();
    renderWithClient(<LabelFilterDropdown selectedKeys={["lbl-env-prod"]} onChange={onChangeMock} />);
    await openDropdown();

    const envProd = optionButton(ENV_PROD_TEXT);
    expect(envProd).toBeDefined();
    fireEvent.click(envProd!);

    expect(onChangeMock).toHaveBeenCalledWith([]);
  });

  it("displays the correct selected count badge", () => {
    renderWithClient(<LabelFilterDropdown selectedKeys={["lbl-env-prod", "lbl-tier-prod"]} onChange={vi.fn()} />);
    expect(screen.getByText("2")).toBeDefined();
  });

  it("stops at 20 chosen labels and explains the server limit", async () => {
    const many = Array.from({ length: 21 }, (_, index) => {
      const n = String(index + 1).padStart(2, "0");
      return { ...access, id: `lbl-${n}`, key: `key${n}`, value: `value${n}`, kind: "business", isProtected: false };
    });
    vi.mocked(apiClient.get).mockResolvedValue(pageOf(many) as never);
    const chosen = many.slice(0, 20).map((label) => label.id);
    const onChangeMock = vi.fn();
    renderWithClient(<LabelFilterDropdown selectedKeys={chosen} onChange={onChangeMock} />);
    await openDropdown();

    const extra = optionButton(/key21:\s*value21/i);
    expect(extra).toBeDefined();
    fireEvent.click(extra!);

    expect(onChangeMock).not.toHaveBeenCalled();
    await waitFor(() => {
      const text = (document.body.textContent ?? "").replace(/\s+/g, " ");
      expect(
        text,
        "choosing a 21st label must explain the server limit of 20",
      ).toMatch(/(at most|up to|no more than|maximum( of)?|limit(ed)? to)\s*20|20\s*(label|id)s?\b/i);
    });
  });

  it("clears labels and re-fetches when switching catalog views", async () => {
    let resolveB!: (value: { data: { items: typeof LABEL_ENV_PROD[]; nextCursor: string | null; hasNextPage: boolean } }) => void;
    const requestB = new Promise<{ data: { items: typeof LABEL_ENV_PROD[]; nextCursor: string | null; hasNextPage: boolean } }>((resolve) => { resolveB = resolve; });
    vi.mocked(apiClient.get)
      .mockResolvedValueOnce(pageOf([LABEL_ENV_PROD, LABEL_TIER_PROD]))
      .mockReturnValueOnce(requestB);

    const onChange = vi.fn();
    const ScopeSwitch = () => {
      const catalog = useCatalogAccess();
      return <button onClick={() => catalog.selectView("shared")}>Shared scope</button>;
    };
    renderWithClient(
      <CatalogAccessProvider>
        <ScopeSwitch />
        <LabelFilterDropdown selectedKeys={["lbl-old"]} onChange={onChange} />
      </CatalogAccessProvider>,
    );
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByText("Shared scope"));
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledTimes(2));
    expect(onChange).toHaveBeenCalledWith([]);

    const workspaceB = { ...access, id: "lbl-workspace-b", key: "team", value: "workspace_b", kind: "business", isProtected: false };
    act(() => { resolveB(pageOf([workspaceB]) as never); });

    fireEvent.click(screen.getByText("Labels").closest("button")!);
    await waitFor(() => expect(optionButton(/team:\s*workspace_b/i)).toBeDefined());
  });
});
