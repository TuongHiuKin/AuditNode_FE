import { createContext, useContext, useMemo, useState } from "react";
import { invalidateSharedCatalog } from "@/shared/catalog/catalogCache";
import { emptyCatalogFilters, type CatalogFilters, type CatalogView } from "@/shared/catalog/types";

interface CatalogAccessValue {
  principalId: string;
  view: CatalogView;
  sharedEnabled: boolean;
  filters: CatalogFilters;
  selectView: (view: CatalogView) => void;
  setFilters: (filters: Partial<CatalogFilters>) => void;
  resetFilters: () => void;
}

const fallbackCatalogAccess: CatalogAccessValue = {
  principalId: "anonymous",
  view: "mine",
  sharedEnabled: false,
  filters: emptyCatalogFilters,
  selectView: () => undefined,
  setFilters: () => undefined,
  resetFilters: () => undefined,
};

// The application root always supplies the provider. The conservative Mine-only
// fallback keeps isolated components and migration-era tests fail-closed.
const CatalogAccessContext = createContext<CatalogAccessValue>(fallbackCatalogAccess);

export function catalogQueryKey(scope: string, principalId: string, view: CatalogView, filters: CatalogFilters) {
  return ["catalog", principalId, scope, view, filters.ownerUserId ?? "all-owners", filters.labelKey ?? "all-label-keys", filters.labelValue ?? "all-label-values"] as const;
}

type CatalogAccessState = {
  principalId: string;
  view: CatalogView;
  sharedEnabled: boolean;
  filters: CatalogFilters;
};

function startState(principalId: string, initialView: CatalogView, initialFilters: CatalogFilters): CatalogAccessState {
  return { principalId, view: initialView, sharedEnabled: initialView === "shared", filters: initialFilters };
}

export function CatalogAccessProvider({
  children,
  initialView = "mine",
  initialFilters = emptyCatalogFilters,
  principalId = "anonymous",
}: {
  children: React.ReactNode;
  initialView?: CatalogView;
  initialFilters?: CatalogFilters;
  principalId?: string;
}) {
  const [state, setState] = useState<CatalogAccessState>(() => startState(principalId, initialView, initialFilters));

  // A new principal starts on its own view and filters. The reset happens inside this component
  // instead of by remounting the provider from above: a remount also remounts everything under
  // it, which threw away what the user had already typed while the session was still restoring.
  const current = state.principalId === principalId
    ? state
    : startState(principalId, initialView, initialFilters);
  if (current !== state) setState(current);

  const { view, sharedEnabled, filters } = current;

  const value = useMemo<CatalogAccessValue>(() => ({
    principalId,
    view,
    sharedEnabled,
    filters,
    selectView(nextView) {
      if (nextView === "shared") {
        invalidateSharedCatalog();
        setState((previous) => ({ ...previous, sharedEnabled: true }));
      }
      if (nextView !== view) setState((previous) => ({ ...previous, filters: emptyCatalogFilters }));
      setState((previous) => ({ ...previous, view: nextView }));
    },
    setFilters(next) { setState((previous) => ({ ...previous, filters: { ...previous.filters, ...next } })); },
    resetFilters() { setState((previous) => ({ ...previous, filters: emptyCatalogFilters })); },
  }), [filters, principalId, sharedEnabled, view]);

  return <CatalogAccessContext.Provider value={value}>{children}</CatalogAccessContext.Provider>;
}

export function useCatalogAccess() {
  return useContext(CatalogAccessContext);
}
