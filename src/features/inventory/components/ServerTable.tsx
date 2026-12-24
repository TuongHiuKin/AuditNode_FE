import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Grid, ChevronDown, ChevronRight, Plus, Filter, X, Check } from "lucide-react";
import { ActionButtons } from "@/features/inventory/components/ActionButtons";
import type { CatalogServer } from "@/features/catalog/api/catalogApi";
import UniversalSearch from "@/shared/ui/UniversalSearch";
import { Dropdown } from "@/shared/ui/Dropdown";
import { useServers } from "@/hooks/queries/useServers";
import { useDatacenters } from "@/hooks/queries/useDatacenters";
import { useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import { getErrorMessage } from "@/shared/utils/errorUtils";
import { LabelBadge, LabelData } from "@/features/inventory/components/LabelBadge";
import { LabelFilterDropdown } from "@/features/catalog/components/LabelFilterDropdown";
import { ENV_OPTIONS } from "@/shared/catalog/environments";
import { ROW_SWITCH_NOTICE, useRowEdit, type RowEditor, type RowSubmit } from "@/shared/hooks/useRowEdit";
import { ServerService } from "@/services/serverService";
import {
  ACTIONS_COLUMN,
  CELL_FIELD,
  ROW_ACTION_BUTTON,
  SERVER_GONE_NOTICE,
  describeRowSaveError,
  optionsWith,
} from "@/features/inventory/components/rowEditShared";

type ServerRow = CatalogServer;

/** A server row edited in place: the columns of the update request that fit a row. */
type ServerDraft = Record<"hostname" | "osType" | "environment" | "status", string>;

const SERVER_STATUSES = ["Active", "Inactive", "Maintenance"];
const SERVER_ENVIRONMENTS = ENV_OPTIONS.filter((value) => value !== "All");
const UNASSIGNED_DATACENTER_ID = "00000000-0000-0000-0000-000000000000";

function toServerDraft(server: ServerRow): ServerDraft {
  return {
    hostname: server.hostname ?? "",
    osType: server.osType ?? "",
    environment: server.environment ?? "",
    status: server.status ?? "",
  };
}

const statusStyles: Record<string, { label: string; dot: string; text: string }> = {
  active: { label: "Active", dot: "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]", text: "text-emerald-400" },
  inactive: { label: "Inactive", dot: "bg-slate-500", text: "text-slate-400" },
  maintenance: { label: "Maintenance", dot: "bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.5)]", text: "text-amber-400" },
  warning: { label: "Warning", dot: "bg-primary animate-pulse shadow-[0_0_8px_rgba(195,57,81,0.5)]", text: "text-primary-strong" },
  standby: { label: "Standby", dot: "bg-slate-400", text: "text-slate-300" },
  retired: { label: "Retired", dot: "bg-slate-600", text: "text-slate-500" },
  unknown: { label: "Unknown", dot: "bg-slate-500", text: "text-slate-400" },
};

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

// ── ServerTable ───────────────────────────────────────────────────────────────
export function ServerTable({
  onEditClick,
  onMigrateClick,
  onDeleteClick,
  filterId,
  onSelectResult,
  onClearFilter,
  selectedIds = [],
  onSelectRow = () => { },
  onSelectAll = () => { },
  isSelectionMode = false,
  selectedColumns = [],
  toggleColumn = () => { },
  toolbarEl = null,
  onOpenCreateDc = () => { },
  onRegisterRowEditGuard,
}: {
  onEditClick: (id: string, type: "SERVER" | "APP") => void;
  onMigrateClick: (id: string) => void;
  onDeleteClick: (id: string, name: string) => void;
  filterId?: string;
  onSelectResult: (id: string, type: 'SERVER' | 'APP') => void;
  onClearFilter: () => void;
  selectedIds?: string[];
  onSelectRow?: (id: string) => void;
  onSelectAll?: (ids: string[]) => void;
  isSelectionMode?: boolean;
  selectedColumns?: string[];
  toggleColumn?: (key: string) => void;
  toolbarEl?: HTMLDivElement | null;
  onOpenCreateDc?: () => void;
  /** Tells the page whether a tab click would drop a changed row; returns true to hold it back. */
  onRegisterRowEditGuard?: (guard: (() => boolean) | null) => void;
}) {
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const [searchQuery, setSearchQuery] = useState("");
  // Default to All. Starting on a single environment hides every server recorded under a
  // different one, and the empty table reads as "you have no servers" rather than "this filter
  // is excluding them".
  const [envFilter, setEnvFilter] = useState("All");
  const [datacenterFilter, setDatacenterFilter] = useState("ALL");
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
  const canManageSystem = view === "mine";

  const { data: servers = [], isLoading, isFetching, isError: isLoadError, error: serversError, hasNextPage, fetchNextPage, isFetchingNextPage } = useServers();
  const { data: datacenters = [] } = useDatacenters();

  const firstFieldId = useCallback((id: string) => `row-${id}-hostname`, []);
  const editButtonId = useCallback((id: string) => `edit-${id}`, []);
  const { editor, dirty, message, open, change, cancel, save, onKeyDown } = useRowEdit<ServerRow, ServerDraft>({
    toDraft: toServerDraft,
    firstFieldId,
    editButtonId,
    latestRow: (row) => servers.find((candidate) => candidate.id === row.id),
  });

  /** The update request: the latest record with the fields the user changed, labels left alone. */
  const submitRow = useCallback<RowSubmit<ServerRow, ServerDraft>["commit"]>(
    async (server, draft) => {
      await ServerService.updateServer(server.id ?? "", {
        hostname: draft.hostname,
        ipAddress: server.ipAddress ?? "",
        osType: draft.osType,
        environment: draft.environment,
        status: draft.status,
        datacenterId: server.datacenterId ?? UNASSIGNED_DATACENTER_ID,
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

  const startRowEdit = (server: ServerRow) => {
    setNotice(null);
    open(server, { commit: submitRow, describeError: describeRowSaveError });
    // The hook keeps a changed row where it is; the remembered filter only moves with the row.
    if (!editor?.saving && (!editor || editor.row.id === server.id || !dirty)) {
      setOpenedFor({ id: server.id ?? "", view, owner: ownerFilter, labels: labelChoice });
    }
  };

  /** A typed character clears the notice a list action raised over the open row. */
  const changeDraft = (patch: Partial<ServerDraft>) => {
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

  const LAST_DC_KEY = "auditnode_last_datacenter";

  useEffect(() => {
    if (datacenters && datacenters.length > 0 && datacenterFilter === "ALL") {
      const savedDcId = localStorage.getItem(LAST_DC_KEY);
      const isValid = savedDcId && (savedDcId === "ALL" || savedDcId === "00000000-0000-0000-0000-000000000000" || datacenters.some(dc => dc.id === savedDcId));
      if (isValid && savedDcId !== "ALL") {
        setDatacenterFilter(savedDcId);
      }
    }
  }, [datacenters, datacenterFilter]);

  const handleDatacenterChange = (newDcId: string) => {
    if (blockedByOpenRow()) return;
    setDatacenterFilter(newDcId);
    localStorage.setItem(LAST_DC_KEY, newDcId);
  };

  const handleEnvFilterChange = (value: string) => {
    if (blockedByOpenRow()) return;
    setEnvFilter(value);
  };

  const handleSearchChange = (value: string) => {
    if (blockedByOpenRow()) return;
    setSearchQuery(value);
  };

  const datacenterOptions = [
    { value: "ALL", label: "All Datacenters" },
    ...datacenters.map(dc => ({ value: dc.id!, label: dc.name! })),
    { value: "00000000-0000-0000-0000-000000000000", label: "Unassigned" }
  ];

  const filteredServers = useMemo(() => {
    if (filterId) {
      return servers.filter((s: ServerRow) => s.id === filterId);
    }
    return servers.filter((s: ServerRow) => {
      const matchesEnv = envFilter === "All" ||
        s.environment?.toLowerCase() === envFilter.toLowerCase();

      const matchesSearch = !searchQuery ||
        s.hostname?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        s.ipAddress?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        s.osType?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        s.environment?.toLowerCase().includes(searchQuery.toLowerCase());

      const matchesDatacenter = datacenterFilter === "ALL" || !datacenterFilter ||
        (datacenterFilter === "00000000-0000-0000-0000-000000000000" && (!s.datacenterId || s.datacenterId === "00000000-0000-0000-0000-000000000000")) ||
        s.datacenterId === datacenterFilter;

      return matchesEnv && matchesDatacenter && matchesSearch;
    });
  }, [servers, searchQuery, envFilter, datacenterFilter, filterId]);

  const allIdsOnPage = useMemo(() => filteredServers.map(s => s.id!).filter(Boolean), [filteredServers]);
  const isAllSelected = allIdsOnPage.length > 0 && allIdsOnPage.every(id => selectedIds.includes(id));

  const toggleRow = (id: string) =>
    setExpandedRows((prev) => ({ ...prev, [id]: !prev[id] }));

  const goToDep = (id: string, env?: string) => {
    let url = `/dependency-manager?entityId=${id}&type=server`;
    if (env) {
      url += `&environment=${env.toLowerCase()}`;
    }
    navigate(url);
  };

  const loadMore = () => {
    if (blockedByOpenRow()) return;
    void fetchNextPage();
  };

  const rowMessage = message ?? notice;
  const openRowId = editor?.row.id ?? null;
  const openRowListed = openRowId !== null && filteredServers.some((server) => server.id === openRowId);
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
  const openRowLoaded = openRowId !== null && servers.some((server) => server.id === openRowId);
  /** A finished reload of the list that did not fail; only then does a missing record close the row. */
  const listSettled = !isLoading && !isFetching && !isLoadError;

  // A finished reload for the same view, owner and labels that no longer returns the open record
  // closes its row; another filter choice, or a reload still running or failed, keeps it open.
  // A changed row says it was not saved.
  useEffect(() => {
    if (!editor || editor.saving) return;
    if (!sameFilter || !listSettled || openRowLoaded) return;
    if (dirty) toast.error(SERVER_GONE_NOTICE);
    cancel();
  }, [editor, sameFilter, listSettled, openRowLoaded, dirty, cancel]);

  const editorProps = (open: RowEditor<ServerRow, ServerDraft>) => ({
    server: open.latest,
    draft: open.draft,
    saving: open.saving,
    message: rowMessage,
    isSelectionMode,
    onChange: changeDraft,
    onCancel: cancel,
    onSave: () => void save(),
    onMoreDetails: () => onEditClick(open.row.id ?? "", "SERVER"),
    onKeyDown,
  });

  // Toolbar content — teleported via portal into InventoryLayout's Tier 2 filter bar
  const toolbarContent = !isSelectionMode ? (
    <>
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
            label="Select Datacenter"
            value={datacenterFilter}
            options={datacenterOptions}
            onChange={handleDatacenterChange}
            onAdd={canManageSystem ? onOpenCreateDc : undefined}
            addLabel="Add Datacenter"
          />

          <div className="hidden h-5 w-px bg-border mx-1 md:block" />

          <Dropdown
            label="Environment"
            value={envFilter}
            options={ENV_OPTIONS.map(opt => ({ value: opt, label: opt === "All" ? "Environment" : opt }))}
            onChange={handleEnvFilterChange}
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
    </>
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
                        onClick={() => onSelectAll(allIdsOnPage)}
                        className={`w-4 h-4 rounded border flex items-center justify-center cursor-pointer transition-all ${isAllSelected ? "bg-primary border-primary" : "border-border hover:border-muted-foreground"
                          }`}
                      >
                        {isAllSelected && <Check size={10} className="text-primary-foreground" />}
                      </div>
                    </th>
                  )}
                  {[
                    { key: "ipAddress", label: "IP Address", width: "w-[9rem]" },
                    { key: "hostname", label: "Hostname", width: "w-[9.25rem]" },
                    { key: "osType", label: "OS Type", width: "w-[9rem]" },
                    { key: "status", label: "Status", width: "w-[11rem]" },
                    { key: "environment", label: "Environment", width: "w-[12rem]" },
                    { key: "labels", label: "Labels", width: "w-[8rem]" },
                  ].map((col) => {
                    const isSelected = selectedColumns.includes(col.key);
                    return (
                      <th
                        key={col.key}
                        className={`${col.width} px-3 py-2 font-label text-[10px] font-bold uppercase tracking-widest transition-all duration-200 ${isSelectionMode ? "cursor-pointer" : ""
                          }`}
                        onClick={() => isSelectionMode && toggleColumn(col.key)}
                      >
                        <div className={`px-3 py-2 rounded-md border transition-all duration-200 ${isSelectionMode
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
                  <th
                    className={`${ACTIONS_COLUMN} px-6 py-4 text-center font-label text-[10px] font-bold uppercase tracking-widest`}
                  >
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {filteredServers.length === 0 && !editor ? (
                  <tr>
                    <td colSpan={isSelectionMode ? 8 : 7} className="px-6 py-12 text-center text-sm text-muted-foreground italic">
                      {/*
                        Three distinct situations, three messages. Reporting "check your backend
                        connection" when the truth is "a filter is excluding everything" sends
                        people debugging the wrong thing.
                      */}
                      {isLoadError
                        ? <span className="inline-flex items-center gap-2">
                            {`Could not load servers: ${getErrorMessage(serversError, "The server may be unreachable.")}`}
                            {labelIds.length > 0 && <button type="button" onClick={() => setFilters({ labelIds: [] })} className="text-primary-strong underline underline-offset-2">Clear labels</button>}
                          </span>
                        : labelIds.length > 0 && servers.length === 0
                          ? <span className="inline-flex items-center gap-2">No servers match these labels.
                              <button type="button" onClick={() => setFilters({ labelIds: [] })} className="text-primary-strong underline underline-offset-2">Clear labels</button>
                            </span>
                          : servers.length > 0
                            ? (hasNextPage ? "No servers match the current filters. More rows can be loaded." : "No servers match the current filters.")
                            : "No servers recorded yet."}
                    </td>
                  </tr>
                ) : (
                  <>
                    {/* An open row stays on screen while a filter hides it and while the list answers
                        for another view, owner or label choice, and until a finished reload for the
                        filter it was opened under says the record is gone. */}
                    {editor && !openRowListed && (otherFilterAnswer || openRowLoaded || !listSettled) && (
                      <ServerRowEditor key={editor.row.id} {...editorProps(editor)} />
                    )}
                    {filteredServers.map((server) =>
                      openRowId === server.id && editor ? (
                        <ServerRowEditor key={server.id} {...editorProps(editor)} />
                      ) : (
                        <ServerRowItem
                          key={server.id}
                          server={server}
                          expanded={!!expandedRows[server.id!]}
                          isSelected={selectedIds.includes(server.id!)}
                          onSelect={() => onSelectRow(server.id!)}
                          onToggle={() => toggleRow(server.id!)}
                          onDepClick={(id, env) => goToDep(id, env)}
                          onEditClick={() => startRowEdit(server)}
                          editButtonId={editButtonId(server.id ?? "")}
                          onMigrateClick={onMigrateClick}
                          onDeleteClick={onDeleteClick}
                          isSelectionMode={isSelectionMode}
                        />
                      ),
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

// ── ServerRowEditor ───────────────────────────────────────────────────────────
function ServerRowEditor({
  server, draft, saving, message, isSelectionMode, onChange, onCancel, onSave, onMoreDetails, onKeyDown,
}: {
  server: ServerRow;
  draft: ServerDraft;
  saving: boolean;
  message: string | null;
  isSelectionMode: boolean;
  onChange: (patch: Partial<ServerDraft>) => void;
  onCancel: () => void;
  onSave: () => void;
  onMoreDetails: () => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}) {
  const fieldId = (field: string) => `row-${server.id}-${field}`;
  return (
    <tr className="border-b border-border bg-panel/40" onKeyDown={onKeyDown}>
      {isSelectionMode && <td className="px-6 py-3" />}
      <td className="px-6 py-3">
        <div className="flex items-center gap-2 font-mono text-muted-foreground">{server.ipAddress}</div>
      </td>
      <td className="px-4 py-3">
        <label htmlFor={fieldId("hostname")} className="sr-only">Hostname of {server.hostname}</label>
        <input
          id={fieldId("hostname")}
          value={draft.hostname}
          disabled={saving}
          onChange={(event) => onChange({ hostname: event.target.value })}
          className={CELL_FIELD}
        />
      </td>
      <td className="px-4 py-3">
        <label htmlFor={fieldId("osType")} className="sr-only">OS type of {server.hostname}</label>
        <input
          id={fieldId("osType")}
          value={draft.osType}
          disabled={saving}
          onChange={(event) => onChange({ osType: event.target.value })}
          className={CELL_FIELD}
        />
      </td>
      <td className="px-4 py-3">
        <label htmlFor={fieldId("status")} className="sr-only">Status of {server.hostname}</label>
        <select
          id={fieldId("status")}
          value={draft.status}
          disabled={saving}
          onChange={(event) => onChange({ status: event.target.value })}
          className={CELL_FIELD}
        >
          {optionsWith(SERVER_STATUSES, draft.status).map((status) => (
            <option key={status} value={status}>{status}</option>
          ))}
        </select>
      </td>
      <td className="px-4 py-3">
        <label htmlFor={fieldId("environment")} className="sr-only">Environment of {server.hostname}</label>
        <select
          id={fieldId("environment")}
          value={draft.environment}
          disabled={saving}
          onChange={(event) => onChange({ environment: event.target.value })}
          className={CELL_FIELD}
        >
          {optionsWith(SERVER_ENVIRONMENTS, draft.environment).map((environment) => (
            <option key={environment} value={environment}>{environment}</option>
          ))}
        </select>
      </td>
      <td className="px-6 py-3">
        <div className="flex flex-wrap gap-1.5 max-w-[200px]">
          {((server as any).labels ?? []).map((label: LabelData, index: number) => (
            <LabelBadge key={(label as any).id || index} label={label} />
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

// ── ServerRowItem ─────────────────────────────────────────────────────────────
function ServerRowItem({
  server, expanded, isSelected, onSelect, onToggle, onDepClick, onEditClick, editButtonId, onMigrateClick, onDeleteClick, isSelectionMode,
}: {
  server: ServerRow;
  expanded: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onToggle: () => void;
  onDepClick: (id: string, env?: string) => void;
  onEditClick: () => void;
  editButtonId?: string;
  onMigrateClick: (id: string) => void;
  onDeleteClick: (id: string, name: string) => void;
  isSelectionMode: boolean;
}) {
  return (
    <>
      <tr
        className={`group cursor-pointer border-b border-border last:border-0 hover:bg-white/[0.02] transition-colors ${expanded ? "bg-surface/60" : ""} ${isSelected ? "bg-primary/5" : ""}`}
        onClick={isSelectionMode ? onSelect : onToggle}
      >
        {isSelectionMode && (
          <td className="px-6 py-4" onClick={(e) => e.stopPropagation()}>
            <div
              onClick={onSelect}
              className={`w-4 h-4 rounded border flex items-center justify-center cursor-pointer transition-all ${isSelected ? "bg-primary border-primary" : "border-border hover:border-muted-foreground"
                }`}
            >
              {isSelected && <Check size={10} className="text-primary-foreground" />}
            </div>
          </td>
        )}
        <td className="px-6 py-4">
          <div className="flex items-center gap-2 font-mono text-muted-foreground">
            {!isSelectionMode && (
              <ChevronRight className={`size-3.5 transition-transform ${expanded ? "rotate-90 text-primary-strong" : ""}`} />
            )}
            {server.ipAddress}
          </div>
        </td>
        <td className="px-6 py-4">
          <div className="font-semibold text-foreground">{server.hostname}</div>
          <div className="text-[11px] text-muted-foreground capitalize">{server.environment || "Unknown"}</div>
          <div className="mt-1 text-[10px] text-muted-foreground">{server.effectivePermission === "owner" ? "Owned by you" : `Shared by ${server.ownerUserId} · ${server.effectivePermission}`}</div>
        </td>
        <td className="px-6 py-4 text-muted-foreground">{server.osType}</td>

        {/* Status */}
        <td className="px-6 py-4">
          {(() => {
            const st = server.status?.toLowerCase() || "unknown";
            const style = statusStyles[st] || statusStyles.unknown;
            return (
              <div className="flex items-center gap-2">
                <span className={`size-2 rounded-full ${style.dot}`} />
                <span className={`text-xs font-medium ${style.text}`}>{style.label}</span>
              </div>
            );
          })()}
        </td>

        <td className="px-6 py-4">
          <span className={`inline-flex px-2 py-0.5 rounded text-[10px] font-label font-bold border tracking-wider ${server.environment === "Production"
              ? "text-primary-strong bg-primary/10 border-primary/20"
              : "text-muted-foreground bg-surface-hover border-border"
            }`}>
            {server.environment?.toUpperCase() ?? "UNKNOWN"}
          </span>
        </td>

        <td className="px-6 py-4">
          <div className="flex flex-wrap gap-1.5 max-w-[200px]">
            {(server as any).labels?.map((label: LabelData, index: number) => (
              <LabelBadge key={(label as any).id || index} label={label} />
            ))}
          </div>
        </td>

        <td className={`${ACTIONS_COLUMN} px-6 py-4 text-center`} onClick={(e) => e.stopPropagation()}>
          <ActionButtons
            capabilities={server.capabilities}
            editButtonId={editButtonId}
            onDepClick={() => onDepClick(server.id || "", server.environment)}
            onEditClick={onEditClick}
            onDeleteClick={() => onDeleteClick(server.id || "", server.hostname || "Server")}
          />
        </td>
      </tr>

      {expanded && !isSelectionMode && (
        <tr className="bg-background/40">
          <td colSpan={isSelectionMode ? 8 : 7} className="p-0 border-t border-border">
            <div className="px-12 py-4">
              <h4 className="text-[10px] font-label font-bold text-muted-foreground uppercase mb-3 flex items-center gap-2 tracking-widest">
                <Grid size={12} /> DEPLOYED APPLICATIONS
              </h4>
              {(server.applications?.length || 0) > 0 ? (
                <table className="w-full text-left bg-surface/40 rounded-lg overflow-hidden border border-border/50">
                  <thead className="bg-surface text-[10px] text-muted-foreground font-label uppercase tracking-wider">
                    <tr>
                      <th className="px-4 py-2 font-bold">App Code</th>
                      <th className="px-4 py-2 font-bold">App Name</th>
                      <th className="px-4 py-2 font-bold">Port</th>
                      <th className="px-4 py-2 font-bold">Protocol</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {server.applications?.map((app) => (
                      <tr key={app.id} className="hover:bg-surface-hover transition-colors text-foreground/80">
                        <td className="px-4 py-2 font-label text-[11px] font-bold tracking-tight">{app.appCode}</td>
                        <td className="px-4 py-2 text-sm">{app.appName}</td>
                        <td className="px-4 py-2 font-label text-[11px] font-bold text-primary-strong tracking-tighter">{app.portNumber}</td>
                        <td className="px-4 py-2 text-[10px] font-label font-bold text-muted-foreground/70 uppercase">{app.protocol}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-xs text-muted-foreground italic px-2 font-body tracking-tight">No applications currently deployed on this server.</p>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
