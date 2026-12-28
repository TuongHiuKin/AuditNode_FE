import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Server, ChevronDown, ChevronRight, Plus, Filter, X, Check } from "lucide-react";
import { ActionButtons } from "@/features/inventory/components/ActionButtons";
import UniversalSearch from "@/shared/ui/UniversalSearch";
import { Dropdown } from "@/shared/ui/Dropdown";
import { LabelBadge } from "@/features/inventory/components/LabelBadge";
import { LabelFilterDropdown } from "@/features/catalog/components/LabelFilterDropdown";
import type { ApplicationResponse } from "@/shared/api/applicationTypes";
import { useCatalogPages } from "@/features/catalog/api/useCatalogPages";
import type { CatalogApplication } from "@/features/catalog/api/catalogApi";
import { useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import { getErrorMessage } from "@/shared/utils/errorUtils";
import { ROW_SWITCH_NOTICE, useRowEdit, type RowEditor, type RowSubmit } from "@/shared/hooks/useRowEdit";
import { ApplicationService } from "@/services/applicationService";
import {
  filterApplicationRows,
  type ApplicationTableFilters,
  type InventoryTableFilters,
} from "@/features/inventory/inventoryFilters";
import {
  ACTIONS_COLUMN,
  APP_GONE_NOTICE,
  CELL_FIELD,
  ROW_ACTION_BUTTON,
  describeRowSaveError,
  optionsWith,
} from "@/features/inventory/components/rowEditShared";

type AppRow = ApplicationResponse & CatalogApplication & {
  description?: string;
};

/** An application row edited in place: the columns of the update request that fit a row. */
type AppDraft = Record<"appName" | "ownerTeam" | "risk", string>;

const RISK_OPTIONS = ["All", "Critical", "High", "Medium", "Low"];
const APP_RISKS = RISK_OPTIONS.filter((value) => value !== "All");

function toAppDraft(app: AppRow): AppDraft {
  return {
    appName: app.appName ?? "",
    ownerTeam: app.ownerTeam ?? "",
    risk: app.risk ?? "",
  };
}

// ── Loading Skeleton ──────────────────────────────────────────────────────────
function TableSkeleton() {
  return (
    <div className="flex-1 flex flex-col gap-3 p-6 animate-pulse">
      {[...Array(4)].map((_, i) => (
        <div key={i} className="h-[52px] bg-surface/60 rounded-lg" />
      ))}
    </div>
  );
}

// ── AppTable ──────────────────────────────────────────────────────────────────
export function AppTable({
  onEditClick,
  onDeleteClick,
  filterId,
  onSelectResult,
  onClearFilter,
  selectedIds = [],
  onSelectRow = () => {},
  onSelectAll = () => {},
  isSelectionMode = false,
  selectionPurpose = null,
  selectedColumns = [],
  toggleColumn = () => {},
  toolbarEl = null,
  onRegisterRowEditGuard,
  onRegisterTableFilters,
}: {
  onEditClick: (id: string, type: "SERVER" | "APP") => void;
  onDeleteClick: (id: string, name: string) => void;
  filterId?: string;
  onSelectResult: (id: string, type: 'SERVER' | 'APP') => void;
  onClearFilter: () => void;
  selectedIds?: string[];
  onSelectRow?: (id: string) => void;
  onSelectAll?: (ids: string[]) => void;
  isSelectionMode?: boolean;
  /** What the open selection is for: an export chooses columns, a move only picks rows. */
  selectionPurpose?: "export" | "move" | null;
  selectedColumns?: string[];
  toggleColumn?: (key: string) => void;
  toolbarEl?: HTMLDivElement | null;
  /** Tells the page whether a tab click would drop a changed row; returns true to hold it back. */
  onRegisterRowEditGuard?: (guard: (() => boolean) | null) => void;
  /** Tells the page the browser filters this table shows, so "Export all matching rows" keeps them. */
  onRegisterTableFilters?: (filters: InventoryTableFilters | null) => void;
}) {
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const [searchQuery, setSearchQuery] = useState("");
  const [riskFilter, setRiskFilter] = useState("All");
  const [notice, setNotice] = useState<string | null>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { view, filters, setFilters } = useCatalogAccess();
  const labelIds = filters.labelIds ?? [];
  const ownerFilter = filters.ownerUserId ?? null;
  /** The label choice a list answer belongs to; a changed one is a filter of the page. */
  const labelChoice = [...labelIds].sort().join(",");
  /** The view, shared owner and label choice the open row was opened under. */
  const [openedFor, setOpenedFor] = useState<{ id: string; view: string; owner: string | null; labels: string } | null>(null);
  const catalogApps = useCatalogPages("applications");
  const apps = catalogApps.items.map((app) => ({ ...app, description: app.techStack })) as AppRow[];
  const { isLoading, isFetching, isError: isLoadError, hasNextPage, fetchNextPage, isFetchingNextPage } = catalogApps;

  const firstFieldId = useCallback((id: string) => `row-${id}-appName`, []);
  const editButtonId = useCallback((id: string) => `edit-${id}`, []);
  const { editor, dirty, message, open, change, cancel, save, onKeyDown } = useRowEdit<AppRow, AppDraft>({
    toDraft: toAppDraft,
    firstFieldId,
    editButtonId,
    latestRow: (row) => apps.find((candidate) => candidate.id === row.id),
  });

  /** The update request: the latest record with the fields the user changed, labels left alone. */
  const submitRow = useCallback<RowSubmit<AppRow, AppDraft>["commit"]>(
    async (app, draft) => {
      await ApplicationService.updateApplication(app.id ?? "", {
        appName: draft.appName,
        ownerTeam: draft.ownerTeam,
        risk: draft.risk,
        icon: app.icon ?? "",
        techStack: app.techStack ?? "",
        labels: null,
      });
      // The row stays in its saving state until the new list is there; a list that failed to
      // reload after a save that worked is not a refused save.
      try {
        await queryClient.invalidateQueries({ queryKey: ["catalog"] });
      } catch {
        // The save went through; the row closes.
      }
    },
    [queryClient],
  );

  const startRowEdit = (app: AppRow) => {
    setNotice(null);
    open(app, { commit: submitRow, describeError: describeRowSaveError });
    // The hook keeps a changed row where it is; the remembered filter only moves with the row.
    if (!editor?.saving && (!editor || editor.row.id === app.id || !dirty)) {
      setOpenedFor({ id: app.id ?? "", view, owner: ownerFilter, labels: labelChoice });
    }
  };

  /** A typed character clears the notice a list action raised over the open row. */
  const changeDraft = (patch: Partial<AppDraft>) => {
    setNotice(null);
    change(patch);
  };

  /** A list action that would drop a changed row waits for the row to be saved or cancelled. */
  const blockedByOpenRow = () => {
    if (!dirty) {
      setNotice(null);
      return false;
    }
    setNotice(ROW_SWITCH_NOTICE);
    return true;
  };

  useEffect(() => {
    if (!onRegisterRowEditGuard) return;
    const openId = editor?.row.id ?? null;
    if (!openId) {
      onRegisterRowEditGuard(null);
      return;
    }
    onRegisterRowEditGuard(() => {
      if (!dirty) return false;
      setNotice(ROW_SWITCH_NOTICE);
      return true;
    });
    return () => onRegisterRowEditGuard(null);
  }, [editor?.row.id, dirty, onRegisterRowEditGuard]);

  const handleSearchChange = (value: string) => {
    if (blockedByOpenRow()) return;
    setSearchQuery(value);
  };

  const handleRiskFilterChange = (value: string) => {
    if (blockedByOpenRow()) return;
    setRiskFilter(value);
  };

  const loadMore = () => {
    if (blockedByOpenRow()) return;
    void fetchNextPage();
  };

  const filteredApps = useMemo(
    () => filterApplicationRows(apps, { searchQuery, riskFilter, filterId }),
    [apps, searchQuery, riskFilter, filterId],
  );

  // "Export all matching rows" keeps the rows this table shows, so the page reads these filters.
  useEffect(() => {
    if (!onRegisterTableFilters) return;
    const filters: ApplicationTableFilters = { searchQuery, riskFilter, filterId };
    onRegisterTableFilters({ type: "applications", filters });
    return () => onRegisterTableFilters(null);
  }, [onRegisterTableFilters, searchQuery, riskFilter, filterId]);

  const allIdsOnPage = useMemo(() => filteredApps.map((app: AppRow) => app.id!).filter(Boolean), [filteredApps]);
  /** The move purpose leaves out the rows the user may not edit; an export may take every row. */
  const movePurpose = isSelectionMode && selectionPurpose === "move";
  const canToggleColumns = isSelectionMode && !movePurpose;
  const selectableIdsOnPage = useMemo(
    () => (movePurpose
      ? filteredApps
        .filter((app: AppRow) => app.capabilities?.canEditProperties === true)
        .map((app: AppRow) => app.id!)
        .filter(Boolean)
      : allIdsOnPage),
    [filteredApps, movePurpose, allIdsOnPage],
  );
  const isAllSelected = selectableIdsOnPage.length > 0
    && selectableIdsOnPage.every((id: string) => selectedIds.includes(id));

  const toggleRow = (id: string) =>
    setExpandedRows((prev) => ({ ...prev, [id]: !prev[id] }));

  const goToDep = (id: string, env?: string) => {
    let url = `/dependency-manager?entityId=${id}&type=app`;
    if (env) {
      url += `&environment=${env.toLowerCase()}`;
    }
    navigate(url);
  };

  const rowMessage = message ?? notice;
  const openRowId = editor?.row.id ?? null;
  const openRowListed = openRowId !== null && filteredApps.some((app) => app.id === openRowId);
  /**
   * The list is answering for the view, the shared owner and the label choice the row was opened
   * under. An owner filter the view cleared (the owner no longer shares anything) counts as the
   * one the row opened under, because its option is gone from the selector.
   */
  const sameFilter = editor !== null && editor.row.id !== undefined && openedFor !== null
    && openedFor.id === editor.row.id && openedFor.view === view && openedFor.labels === labelChoice
    && (ownerFilter === openedFor.owner || ownerFilter === null);
  /** The list is answering for another view, owner or label choice than the row was opened under. */
  const otherFilterAnswer = editor !== null && editor.row.id !== undefined && openedFor !== null
    && openedFor.id === editor.row.id && !sameFilter;
  /** The record is still among the loaded pages, whether or not a filter of the page shows it. */
  const openRowLoaded = openRowId !== null && apps.some((app: AppRow) => app.id === openRowId);
  /** A finished reload of the list that did not fail; only then does a missing record close the row. */
  const listSettled = !isLoading && !isFetching && !isLoadError;

  // A finished reload for the same view, owner and labels that no longer returns the open record
  // closes its row; another filter choice, or a reload still running or failed, keeps it open.
  // A changed row says it was not saved.
  useEffect(() => {
    if (!editor || editor.saving) return;
    if (!sameFilter || !listSettled || openRowLoaded) return;
    if (dirty) toast.error(APP_GONE_NOTICE);
    cancel();
  }, [editor, sameFilter, listSettled, openRowLoaded, dirty, cancel]);

  const editorProps = (open: RowEditor<AppRow, AppDraft>) => ({
    app: open.latest,
    draft: open.draft,
    saving: open.saving,
    message: rowMessage,
    isSelectionMode,
    onChange: changeDraft,
    onCancel: cancel,
    onSave: () => void save(),
    onMoreDetails: () => onEditClick(open.row.id ?? "", "APP"),
    onKeyDown,
  });

  // Toolbar content — teleported via portal into InventoryLayout's shrink-0 slot
  const toolbarContent = !isSelectionMode ? (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 bg-transparent">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        {!filterId ? (
          <>
            <div className="w-full md:w-64">
              <UniversalSearch
                value={searchQuery}
                onChange={handleSearchChange}
                onSelectResult={onSelectResult}
                placeholder="Filter results..."
                inputClassName="py-1.5 h-[34px]"
              />
            </div>
            
            <div className="hidden h-5 w-px bg-border mx-1 md:block" />
            
            <Dropdown
              label="Risk Level"
              value={riskFilter}
              options={RISK_OPTIONS.map(opt => ({ value: opt, label: opt === "All" ? "Risk Level" : opt }))}
              onChange={handleRiskFilterChange}
            />
            
            <div className="hidden h-5 w-px bg-border mx-1 md:block" />
            
            <div className="w-full md:w-auto">
              <LabelFilterDropdown
                selectedKeys={labelIds}
                onChange={(labelIds) => setFilters({ labelIds })}
              />
            </div>
          </>
        ) : (
          <div className="flex items-center gap-2 text-xs text-muted-foreground bg-surface px-3 py-2 rounded-lg border border-border">
            <span className="font-semibold text-primary-strong">FILTERED VIEW</span>
            <span className="opacity-50">|</span>
            <span className="truncate max-w-[150px] font-label">ID: {filterId}</span>
            <button onClick={onClearFilter} className="text-muted-foreground hover:text-foreground ml-1 transition-colors">
              <X size={12} />
            </button>
          </div>
        )}
      </div>
    </div>
  ) : null;

  return (
    <>
      {/* Teleport toolbar into InventoryLayout's fixed shrink-0 slot */}
      {toolbarEl && toolbarContent && createPortal(toolbarContent, toolbarEl)}

      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {isLoading ? (
          <TableSkeleton />
        ) : (
          <div className="overflow-auto flex-1 relative min-h-0">
          <table className="w-full min-w-[56rem] table-fixed text-left">
            <thead className="sticky top-0 z-10 bg-panel shadow-sm outline outline-1 outline-border outline-offset-[-1px]">
              <tr className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                {isSelectionMode && (
                  <th className="px-6 py-4 w-12">
                    <div 
                      onClick={() => onSelectAll(selectableIdsOnPage)}
                      className={`w-4 h-4 rounded border flex items-center justify-center cursor-pointer transition-all ${
                        isAllSelected ? "bg-primary border-primary" : "border-border hover:border-muted-foreground"
                      }`}
                    >
                      {isAllSelected && <Check size={10} className="text-primary-foreground" />}
                    </div>
                  </th>
                )}
                {[
                  { key: "appCode", label: "App Code" },
                  { key: "appName", label: "Application Name" },
                  { key: "ownerTeam", label: "Owner" },
                  { key: "risk", label: "Risk Level" },
                  { key: "labels", label: "Labels" },
                ].map((col) => {
                  const isSelected = selectedColumns.includes(col.key);
                  return (
                    <th 
                      key={col.key} 
                      className={`px-3 py-2 font-label text-[10px] font-bold uppercase tracking-widest transition-all duration-200 ${
                        canToggleColumns ? "cursor-pointer" : ""
                      }`}
                      onClick={() => canToggleColumns && toggleColumn(col.key)}
                    >
                      <div className={`px-3 py-2 rounded-md border transition-all duration-200 ${
                        canToggleColumns
                          ? isSelected 
                            ? "bg-primary/20 border-primary text-primary-strong shadow-[0_0_10px_rgba(195,57,81,0.1)]" 
                            : "bg-transparent border-transparent hover:bg-surface-hover text-muted-foreground"
                          : "border-transparent"
                      }`}>
                        {col.label}
                      </div>
                    </th>
                  );
                })}
                <th className={`${ACTIONS_COLUMN} px-6 py-4 text-center font-label text-[10px] font-bold uppercase tracking-widest`}>
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {filteredApps.length === 0 && !editor ? (
                <tr>
                  <td colSpan={isSelectionMode ? 7 : 6} className="px-6 py-12 text-center text-sm text-muted-foreground italic">
                    {catalogApps.isError
                      ? <span className="inline-flex items-center gap-2">
                          {`Could not load applications: ${getErrorMessage(catalogApps.error, "The server may be unreachable.")}`}
                          {labelIds.length > 0 && <button type="button" onClick={() => setFilters({ labelIds: [] })} className="text-primary-strong underline underline-offset-2">Clear labels</button>}
                        </span>
                      : labelIds.length > 0 && apps.length === 0
                        ? <span className="inline-flex items-center gap-2">No applications match these labels.
                            <button type="button" onClick={() => setFilters({ labelIds: [] })} className="text-primary-strong underline underline-offset-2">Clear labels</button>
                          </span>
                        : apps.length > 0
                          ? (hasNextPage ? "No applications match the current filters. More rows can be loaded." : "No applications match the current filters.")
                          : searchQuery ? "No applications match your search." : "No applications found. Check your backend connection."}
                  </td>
                </tr>
              ) : (
                <>
                  {/* An open row stays on screen while a filter hides it and while the list answers
                      for another view, owner or label choice, and until a finished reload for the
                      filter it was opened under says the record is gone. */}
                  {editor && !openRowListed && (otherFilterAnswer || openRowLoaded || !listSettled) && (
                    <AppRowEditor key={editor.row.id} {...editorProps(editor)} />
                  )}
                  {filteredApps.map((app: AppRow) =>
                    openRowId === app.id && editor ? (
                      <AppRowEditor key={app.id} {...editorProps(editor)} />
                    ) : (
                      <AppRowItem 
                        key={app.id} 
                        app={app} 
                        expanded={!!expandedRows[app.id!]}
                        isSelected={selectedIds.includes(app.id!)}
                        onSelect={() => onSelectRow(app.id!)}
                        onToggle={() => toggleRow(app.id!)} 
                        onDepClick={(id, env) => goToDep(id, env)} 
                        onEditClick={() => startRowEdit(app)}
                        editButtonId={editButtonId(app.id ?? "")}
                        onDeleteClick={onDeleteClick}
                        isSelectionMode={isSelectionMode}
                        movePurpose={movePurpose}
                      />
                    )
                  )}
                </>
              )}
            </tbody>
          </table>
          {hasNextPage && <div className="flex justify-center border-t border-border p-3"><button className="rounded-lg border border-border px-4 py-2 text-xs font-semibold text-foreground disabled:opacity-50" disabled={isFetchingNextPage} onClick={loadMore}>{isFetchingNextPage ? "Loading…" : "Load more"}</button></div>}
        </div>
      )}
    </div>
    </>
  );
}

// ── AppRowEditor ──────────────────────────────────────────────────────────────
function AppRowEditor({
  app, draft, saving, message, isSelectionMode, onChange, onCancel, onSave, onMoreDetails, onKeyDown,
}: {
  app: AppRow;
  draft: AppDraft;
  saving: boolean;
  message: string | null;
  isSelectionMode: boolean;
  onChange: (patch: Partial<AppDraft>) => void;
  onCancel: () => void;
  onSave: () => void;
  onMoreDetails: () => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}) {
  const fieldId = (field: string) => `row-${app.id}-${field}`;
  return (
    <tr className="border-b border-border bg-panel/40" onKeyDown={onKeyDown}>
      {isSelectionMode && <td className="px-6 py-3" />}
      <td className="px-6 py-3 font-label text-[11px] font-bold text-foreground tracking-tight">{app.appCode}</td>
      <td className="px-4 py-3">
        <label htmlFor={fieldId("appName")} className="sr-only">Application name of {app.appName}</label>
        <input
          id={fieldId("appName")}
          value={draft.appName}
          disabled={saving}
          onChange={(event) => onChange({ appName: event.target.value })}
          className={CELL_FIELD}
        />
      </td>
      <td className="px-4 py-3">
        <label htmlFor={fieldId("ownerTeam")} className="sr-only">Owner team of {app.appName}</label>
        <input
          id={fieldId("ownerTeam")}
          value={draft.ownerTeam}
          disabled={saving}
          onChange={(event) => onChange({ ownerTeam: event.target.value })}
          className={CELL_FIELD}
        />
      </td>
      <td className="px-4 py-3">
        <label htmlFor={fieldId("risk")} className="sr-only">Risk level of {app.appName}</label>
        <select
          id={fieldId("risk")}
          value={draft.risk}
          disabled={saving}
          onChange={(event) => onChange({ risk: event.target.value })}
          className={CELL_FIELD}
        >
          {optionsWith(APP_RISKS, draft.risk).map((risk) => (
            <option key={risk} value={risk}>{risk}</option>
          ))}
        </select>
      </td>
      <td className="px-6 py-3">
        <div className="flex flex-wrap gap-1.5 max-w-[200px]">
          {(app.labels ?? []).map((label) => (
            <LabelBadge key={label.key} label={label} />
          ))}
        </div>
      </td>
      <td className={`${ACTIONS_COLUMN} px-4 py-3 text-center`} onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-col items-center gap-1">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onSave}
              className={`${ROW_ACTION_BUTTON} border-primary bg-primary text-primary-foreground`}
            >
              Save
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={onCancel}
              className={`${ROW_ACTION_BUTTON} border-border text-foreground`}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={onMoreDetails}
              className={`${ROW_ACTION_BUTTON} border-border text-foreground`}
            >
              More details
            </button>
          </div>
          {message && <p role="alert" className="text-xs text-destructive">{message}</p>}
        </div>
      </td>
    </tr>
  );
}

// ── AppRowItem ────────────────────────────────────────────────────────────────
function AppRowItem({
  app, expanded, isSelected, onSelect, onToggle, onDepClick, onEditClick, editButtonId, onDeleteClick, isSelectionMode, movePurpose,
}: { 
  app: AppRow; 
  expanded: boolean; 
  isSelected: boolean;
  onSelect: () => void;
  onToggle: () => void; 
  onDepClick: (id: string, env?: string) => void;
  onEditClick: () => void;
  editButtonId?: string;
  onDeleteClick: (id: string, name: string) => void;
  isSelectionMode: boolean;
  /** The move selection only takes rows the user may edit, and marks them with a real checkbox. */
  movePurpose?: boolean;
}) {
  const riskStyle =
    app.risk === "Critical" || app.risk === "High" ? "text-danger bg-danger/10 border-danger/20" :
    app.risk === "Medium"   ? "text-warning bg-warning/10 border-warning/20" :
                              "text-muted-foreground bg-surface-hover border-border";
  const canEditRow = app.capabilities?.canEditProperties === true;
  const selectable = !movePurpose || canEditRow;
  const rowSelect = () => {
    if (selectable) onSelect();
  };
  const rowNoticeId = `row-move-notice-${app.id}`;
  return (
    <>
      <tr className={`group cursor-pointer border-b border-border last:border-0 hover:bg-white/[0.02] transition-colors ${expanded ? "bg-surface/60" : ""} ${isSelected ? "bg-primary/5" : ""}`}
        onClick={isSelectionMode ? rowSelect : onToggle}>
        {isSelectionMode && (
          <td className="px-6 py-4" onClick={(e) => e.stopPropagation()}>
            {movePurpose ? (
              canEditRow ? (
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => onSelect()}
                  aria-label={app.appName}
                  className="h-4 w-4 cursor-pointer accent-primary"
                />
              ) : (
                <>
                  <input
                    type="checkbox"
                    checked={false}
                    readOnly
                    disabled
                    aria-label={app.appName}
                    aria-describedby={rowNoticeId}
                    title="You do not have permission to move this application."
                    className="h-4 w-4 cursor-not-allowed opacity-50"
                  />
                  <span id={rowNoticeId} className="sr-only">You do not have permission to move this application.</span>
                </>
              )
            ) : (
              <div 
                onClick={onSelect}
                className={`w-4 h-4 rounded border flex items-center justify-center cursor-pointer transition-all ${
                  isSelected ? "bg-primary border-primary" : "border-border hover:border-muted-foreground"
                }`}
              >
                {isSelected && <Check size={10} className="text-primary-foreground" />}
              </div>
            )}
          </td>
        )}
        <td className="px-6 py-4 font-label text-[11px] font-bold text-foreground flex items-center gap-2 tracking-tight">
          {!isSelectionMode && (
            expanded ? <ChevronDown size={14} className="text-muted-foreground" /> : <ChevronRight size={14} className="text-muted-foreground" />
          )}
          {app.appCode}
        </td>
        <td className="px-6 py-4 font-medium text-sm text-foreground/90">
          <div>{app.appName}</div>
          {app.description && <div className="text-[10px] text-muted-foreground font-normal mt-0.5">{app.description}</div>}
          <div className="mt-1 text-[10px] text-muted-foreground">{app.effectivePermission === "owner" ? "Owned by you" : `Shared by ${app.ownerUserId} · ${app.effectivePermission}`}</div>
        </td>
        <td className="px-6 py-4 text-sm text-muted-foreground/80">{app.ownerTeam}</td>
        <td className="px-6 py-4">
          <span className={`inline-flex px-2 py-0.5 rounded text-[10px] font-label font-bold border uppercase tracking-tighter ${riskStyle}`}>{app.risk ?? "N/A"}</span>
        </td>
        <td className="px-6 py-4">
          <div className="flex flex-wrap gap-1.5 max-w-[200px]">
            {(app.labels ?? []).map((label) => (
              <LabelBadge key={label.key} label={label} />
            ))}
          </div>
        </td>
        <td className={`${ACTIONS_COLUMN} px-6 py-4 text-center`} onClick={(e) => e.stopPropagation()}>
          <ActionButtons 
            capabilities={app.capabilities}
            editButtonId={editButtonId}
            onDepClick={() => onDepClick(app.id!)}
            onEditClick={onEditClick}
            onDeleteClick={() => onDeleteClick(app.id!, app.appName || "")}
          />
        </td>
      </tr>

      {expanded && !isSelectionMode && (
        <tr className="bg-background/40">
          <td colSpan={isSelectionMode ? 7 : 6} className="p-0 border-t border-border">
            <div className="px-12 py-4">
              <h4 className="text-[10px] font-label font-bold text-muted-foreground uppercase mb-3 flex items-center gap-2 tracking-widest">
                <Server size={12} /> DEPLOYED SERVERS
              </h4>
              {(app.servers?.length || 0) > 0 ? (
                <table className="w-full text-left bg-surface/40 rounded-lg overflow-hidden border border-border/50">
                  <thead className="bg-surface text-[10px] text-muted-foreground font-label uppercase tracking-wider">
                    <tr>
                      <th className="px-4 py-2 font-bold">Hostname</th>
                      <th className="px-4 py-2 font-bold">IP Address</th>
                      <th className="px-4 py-2 font-bold">Port</th>
                      <th className="px-4 py-2 font-bold">Protocol</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {app.servers?.map((srv) => (
                      <tr key={srv.id} className="hover:bg-surface-hover transition-colors text-foreground/80">
                        <td className="px-4 py-2 text-sm">{srv.hostname}</td>
                        <td className="px-4 py-2 font-label text-[11px]">{srv.ipAddress}</td>
                        <td className="px-4 py-2 font-label text-[11px]">{srv.portNumber}</td>
                        <td className="px-4 py-2">
                          <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-label font-bold border text-muted-foreground bg-surface-hover border-border">
                            {srv.protocol?.toUpperCase() ?? "UNKNOWN"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-xs text-muted-foreground italic px-2 font-body tracking-tight">This application is not associated with any known servers.</p>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
