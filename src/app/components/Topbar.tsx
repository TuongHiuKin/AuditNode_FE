import { Menu, Share2 } from "lucide-react";
import { useInRouterContext, useLocation } from "react-router";
import { useMobileNav } from "@/app/hooks/useMobileNav";
import { useHeader } from "@/app/hooks/useHeader";
import { useEffect, useMemo, useState } from "react";
import { MineSharedSwitch } from "@/features/catalog/components/MineSharedSwitch";
import { ShareLabelModal } from "@/features/label-sharing/components/ShareLabelModal";
import { useCatalogPages } from "@/features/catalog/api/useCatalogPages";
import { useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";

/** The administration pages carry no catalog, so their header shows no catalog controls. */
export function isAdministrationPath(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

export function Topbar() {
  // A topbar rendered on its own (its unit test) has no router; it keeps the catalog controls.
  return useInRouterContext() ? <RoutedTopbar /> : <TopbarFrame showCatalogControls />;
}

function RoutedTopbar() {
  const { pathname } = useLocation();
  return <TopbarFrame showCatalogControls={!isAdministrationPath(pathname)} />;
}

function TopbarFrame({ showCatalogControls }: { showCatalogControls: boolean }) {
  const { breadcrumbs } = useHeader();
  const { isMobile, open: mobileNavOpen, setOpen: setMobileNavOpen } = useMobileNav();
  // The share dialog is a sibling of the header, never a child: the header's backdrop blur would
  // become the containing block of its fixed overlay.
  const [shareOpen, setShareOpen] = useState(false);
  return (
    <div className="z-20 shrink-0">
      <header className="bg-panel/70 backdrop-blur-md border-b border-border px-3 md:px-6 flex flex-wrap items-center justify-between gap-2 py-2 md:min-h-16 md:py-1">
        {isMobile && (
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            data-testid="sidebar-open-btn"
            aria-label="Open navigation"
            aria-controls="app-sidebar"
            aria-expanded={mobileNavOpen}
            className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-surface text-muted-foreground hover:text-foreground transition-colors"
          >
            <Menu className="size-4" />
          </button>
        )}
      <div className="flex min-w-0 grow items-center gap-2 font-mono text-[11px] uppercase tracking-[0.16em] md:grow-0">
        {breadcrumbs.map((crumb, index) => {
          const isLast = index === breadcrumbs.length - 1;
          return (
            <div key={index} className="flex items-center gap-2">
              <span className={`truncate ${isLast ? "text-foreground font-semibold" : "text-muted-foreground"}`}>
                {crumb}
              </span>
              {!isLast && <span className="text-border">/</span>}
            </div>
          );
        })}
      </div>

      {showCatalogControls && <CatalogHeaderControls onShare={() => setShareOpen(true)} />}
    </header>
    {shareOpen && <ShareLabelModal open onOpenChange={() => setShareOpen(false)} />}
    </div>
  );
}

/** The catalog controls of the header: shared-by owner, Share label and the view switch. */
function CatalogHeaderControls({ onShare }: { onShare: () => void }) {
  const { view, filters, setFilters } = useCatalogAccess();
  const labels = useCatalogPages("labels", { ignoreOwnerFilter: true });
  const manageableLabels = labels.items.filter((label) => label.capabilities.canManageGrants);
  const sharedOwners = useMemo(() => [...new Set(labels.items.map((label) => label.ownerUserId))].sort(), [labels.items]);

  useEffect(() => {
    if (view === "shared" && !filters.ownerUserId && sharedOwners.length > 0) {
      setFilters({ ownerUserId: sharedOwners[0] });
    }
  }, [filters.ownerUserId, setFilters, sharedOwners, view]);

  return (
    <div className="flex w-full flex-wrap items-center gap-3 md:w-auto md:gap-4">
      {view === "shared" && <label className="grid gap-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">Shared by
        <select aria-label="Shared catalog owner" value={filters.ownerUserId ?? ""} onChange={(event) => setFilters({ ownerUserId: event.target.value || null, labelIds: [] })} className="h-[34px] min-w-40 rounded-lg border border-border bg-surface px-2 text-xs normal-case tracking-normal text-foreground">
          {sharedOwners.length === 0 && <option value="">No shared owners</option>}
          {sharedOwners.map((owner) => <option key={owner} value={owner}>{owner}</option>)}
        </select>
      </label>}
      {view === "shared" && labels.hasNextPage && <button type="button" onClick={() => void labels.fetchNextPage()} disabled={labels.isFetchingNextPage} className="h-[34px] rounded-lg border border-border bg-surface px-3 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">
        {labels.isFetchingNextPage ? "Loading…" : "Load more owners"}
      </button>}
      {manageableLabels.length > 0 && <button onClick={onShare} className="flex h-[34px] items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 text-xs font-semibold text-primary-strong hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"><Share2 size={14} />Share label</button>}
      <MineSharedSwitch />
    </div>
  );
}
