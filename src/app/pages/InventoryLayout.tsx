import { lazy, Suspense, useState, useEffect, useCallback, useRef, type RefObject } from "react";
import { NavLink, Outlet, useOutletContext, useLocation } from "react-router";
import { Server, Grid, Cloud, Download, ChevronDown, FileText, Upload, X, ArrowRight, Plus, MoveRight } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useHeader } from "@/app/hooks/useHeader";
import { exportToExcel, exportToCSV, ExportFormat } from "@/shared/utils/exportUtils";
import apiClient from "@/shared/api/client";
import { useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import type { ApplicationResponse } from "@/shared/api/applicationTypes";
import {
  buildExportParams,
  mapApplicationExportRows,
  mapServerExportRows,
  selectExportColumns,
  unwrapExportList,
  type ServerExportRecord,
} from "@/shared/utils/inventoryExport";
import { getErrorMessage } from "@/shared/utils/errorUtils";
import type { CatalogApplication, CatalogServer } from "@/shared/catalog/types";
import {
  filterApplicationRows,
  filterServerRows,
  type InventoryTableFilters,
} from "@/features/inventory/inventoryFilters";
import { fetchAllCatalogRows } from "@/features/inventory/exportAllRows";

import { RegisterModal } from "@/features/inventory/components/RegisterModal";
import { CreateDatacenterModal } from "@/features/inventory/components/CreateDatacenterModal";
import { MoveApplicationsDialog } from "@/features/inventory/components/MoveApplicationsDialog";

const BulkImportModal = lazy(() => import("@/features/inventory/components/BulkImportModal")
  .then((module) => ({ default: module.BulkImportModal })));

/** What an open selection is for: an export picks columns as well, a move only picks rows. */
type SelectionPurpose = "export" | "move";

// Context type shared with child routes
type InventoryOutletContext = {
  onRefresh: () => void;
  selectedIds: string[];
  onSelectRow: (id: string) => void;
  onSelectAll: (ids: string[]) => void;
  isSelectionMode: boolean;
  /** Null while no selection is open. */
  selectionPurpose: SelectionPurpose | null;
  selectedColumns: string[];
  toggleColumn: (key: string) => void;
  toolbarEl: HTMLDivElement | null;
  onOpenCreateDc: () => void;
  /** The open table tells the tab bar when a tab click would drop a changed row. */
  registerRowEditGuard: (guard: (() => boolean) | null) => void;
  /** The open table tells the page the browser filters it shows, for "Export all matching rows". */
  registerTableFilters: (filters: InventoryTableFilters | null) => void;
  /** The External services tab tells the top row how to open its record dialog. */
  registerRecordService: (open: (() => void) | null) => void;
  /** The top row's Record service button; the dialog hands focus back to it when it closes. */
  recordServiceButtonRef: RefObject<HTMLButtonElement | null>;
};

export function useInventoryContext() {
  return useOutletContext<InventoryOutletContext>();
}

const inventoryTabs = [
  { name: "Servers", path: "/inventory/servers", icon: <Server size={16} />, type: "servers" as const },
  { name: "Applications", path: "/inventory/applications", icon: <Grid size={16} />, type: "applications" as const },
  { name: "External services", path: "/inventory/external-services", icon: <Cloud size={16} />, type: "external-services" as const },
];

interface ColumnOption {
  key: string;
  label: string;
}

const SERVER_COLUMNS: ColumnOption[] = [
  { key: "ipAddress", label: "IP Address" },
  { key: "hostname", label: "Hostname" },
  { key: "osType", label: "OS Type" },
  { key: "environment", label: "Environment" },
  { key: "status", label: "Status" },
  { key: "datacenterName", label: "Datacenter" },
  { key: "labels", label: "Labels" },
];

const APP_COLUMNS: ColumnOption[] = [
  { key: "appCode", label: "App Code" },
  { key: "appName", label: "Application Name" },
  { key: "ownerTeam", label: "Owner Team" },
  { key: "risk", label: "Risk Level" },
  { key: "portNumber", label: "Port" },
  { key: "protocol", label: "Protocol" },
  { key: "portMappingId", label: "Port Mapping ID" },
  { key: "serverName", label: "Deployment Server" },
  { key: "techStack", label: "Tech Stack" },
  { key: "labels", label: "Labels" },
];

export function InventoryLayout() {
  const { setHeader } = useHeader();
  const { view, filters } = useCatalogAccess();
  const labelIds = filters.labelIds ?? [];
  const ownerFilter = filters.ownerUserId ?? null;
  const labelFilterKey = (filters.labelIds ?? []).join(",");
  const canEditInventory = view === "mine";
  const canImport = view === "mine";

  const queryClient = useQueryClient();
  const location = useLocation();
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isBulkImportOpen, setIsBulkImportOpen] = useState(false);
  const [isRegisterModalOpen, setIsRegisterModalOpen] = useState(false);
  const [isCreateDcOpen, setIsCreateDcOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("excel");
  const [selectionPurpose, setSelectionPurpose] = useState<SelectionPurpose | null>(null);
  const [isMoveDialogOpen, setIsMoveDialogOpen] = useState(false);
  const isSelectionMode = selectionPurpose !== null;
  const [isExporting, setIsExporting] = useState(false);
  const [isExportingAll, setIsExportingAll] = useState(false);
  /** The running "Export all matching rows" walk; aborting it stops the run and its request. */
  const exportAllRun = useRef<AbortController | null>(null);
  const tableFiltersRef = useRef<InventoryTableFilters | null>(null);
  const registerTableFilters = useCallback((tableFilters: InventoryTableFilters | null) => {
    tableFiltersRef.current = tableFilters;
  }, []);
  const [toolbarEl, setToolbarEl] = useState<HTMLDivElement | null>(null);
  const recordServiceOpener = useRef<(() => void) | null>(null);
  const registerRecordService = useCallback((open: (() => void) | null) => {
    recordServiceOpener.current = open;
  }, []);
  const recordServiceButtonRef = useRef<HTMLButtonElement | null>(null);
  
  // Row Selection State
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // The open table's guard: returns true while a changed row would be lost by leaving the tab.
  const rowEditGuard = useRef<(() => boolean) | null>(null);
  const registerRowEditGuard = useCallback((guard: (() => boolean) | null) => {
    rowEditGuard.current = guard;
  }, []);

  // Determine current type based on path
  const currentTab = inventoryTabs.find(tab => location.pathname === tab.path) || inventoryTabs[0];
  const columns = currentTab.type === "servers"
    ? SERVER_COLUMNS
    : currentTab.type === "applications"
      ? APP_COLUMNS
      : [];
  const headerCrumb = currentTab.type === "servers"
    ? "SERVER INVENTORY"
    : currentTab.type === "applications"
      ? "APPLICATION INVENTORY"
      : "EXTERNAL SERVICES";
  /** Exporting belongs to the Servers and Applications tabs; those two keep their own routes. */
  const exportType = currentTab.type === "servers" ? "servers" as const : "applications" as const;

  // Column Selection State
  const [selectedColumns, setSelectedColumns] = useState<string[]>(columns.map(c => c.key));

  useEffect(() => {
    setHeader(
      ["INVENTORY", headerCrumb],
      "Infrastructure Inventory",
      "Manage the expected state of servers and registered applications.",
      currentTab.type === "external-services" ? <Cloud size={20} /> : <Server size={20} />
    );
  }, [setHeader, currentTab.type, headerCrumb]);

  // Sync columns when tab changes
  useEffect(() => {
    setSelectedColumns(columns.map(c => c.key));
  }, [currentTab.type]);

  // Clear selection when switching tabs or exiting selection mode
  useEffect(() => {
    setSelectedIds([]);
  }, [location.pathname, isSelectionMode]);

  // A changed label filter changes the rows on screen, so yesterday's selection must not survive.
  useEffect(() => {
    setSelectedIds([]);
  }, [labelFilterKey]);

  // The move selection belongs to the Applications tab of the user's own catalog: leaving either
  // ends it and closes its dialog. The export selection keeps the behaviour it has today.
  useEffect(() => {
    if (selectionPurpose !== "move") return;
    if (currentTab.type === "applications" && view === "mine") return;
    setSelectionPurpose(null);
    setIsMoveDialogOpen(false);
    setSelectedIds([]);
  }, [selectionPurpose, currentTab.type, view]);

  // Export mode, move mode and a running "Export all matching rows" end when the External
  // services tab opens; between Servers and Applications they behave as they do today.
  useEffect(() => {
    if (currentTab.type !== "external-services") return;
    exportAllRun.current?.abort();
    exportAllRun.current = null;
    setIsExportingAll(false);
    setSelectionPurpose(null);
    setSelectedIds([]);
    setIsMoveDialogOpen(false);
  }, [currentTab.type]);

  const onRefresh = () => {
    queryClient.invalidateQueries({ queryKey: ["catalog"] });
  };

  const onSelectRow = (id: string) => {
    setSelectedIds(prev => 
      prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]
    );
  };

  const onSelectAll = (ids: string[]) => {
    setSelectedIds(prev => {
      const allSelected = ids.every(id => prev.includes(id));
      if (allSelected) {
        return prev.filter(id => !ids.includes(id));
      } else {
        const newSet = new Set([...prev, ...ids]);
        return Array.from(newSet);
      }
    });
  };

  const toggleColumn = (key: string) => {
    setSelectedColumns(prev =>
      prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
    );
  };

  const enableSelectionMode = (format: ExportFormat) => {
    if (rowEditGuard.current?.()) return;
    setExportFormat(format);
    setSelectionPurpose("export");
    setIsExportOpen(false);
  };

  const disableSelectionMode = () => {
    // Cancel also stops a running "Export all matching rows" walk; a stopped run writes no file.
    exportAllRun.current?.abort();
    exportAllRun.current = null;
    setIsExportingAll(false);
    setSelectionPurpose(null);
    setSelectedIds([]);
  };

  /** The move selection starts only while no changed row would be lost by leaving it. */
  const startMoveSelection = () => {
    if (rowEditGuard.current?.()) return;
    setSelectionPurpose("move");
    setSelectedIds([]);
  };

  /** After a move that worked: the selection ends and the maps load the new placement. */
  const handleMoved = () => {
    setIsMoveDialogOpen(false);
    setSelectionPurpose(null);
    setSelectedIds([]);
    void queryClient.invalidateQueries({ queryKey: ["catalog"] });
    void queryClient.invalidateQueries({ queryKey: ["catalog-graph"] });
  };

  const exportBaseFileName = (type: "servers" | "applications") => {
    const date = new Date().toISOString().split("T")[0];
    const catalogName = (view === "mine" ? "My_Catalog" : "Shared_Catalog")
      .replace(/[^a-zA-Z0-9_-]+/g, "_");
    const typeLabel = type === "servers" ? "Servers" : "Applications";
    return `${catalogName}_${typeLabel}_AuditExport_${date}`;
  };

  const handleExportNow = async () => {
    // Step 1: Validation
    if (selectedIds.length === 0) {
      toast.error("Please select at least one row to export.");
      return;
    }

    if (selectedColumns.length === 0) {
      toast.error("Please select at least one column to export.");
      return;
    }

    // Step 2: Loading State
    setIsExporting(true);
    try {
      // Step 3: API Fetch (Bulk fetch with specific IDs and /export endpoint)
      const baseEndpoint = currentTab.type === "servers" ? "/api/v1/servers" : "/api/v1/applications";
      const response = await apiClient.get<unknown>(`${baseEndpoint}/export`, {
        params: { ids: selectedIds, view },
        paramsSerializer: (params: unknown) => {
          const { ids, view: catalogView } = params as { ids: string[]; view: string };
          return buildExportParams(ids, catalogView).toString();
        },
        catalogRequest: true,
        catalogView: view,
      });
      const mappedRows = currentTab.type === "servers"
        ? mapServerExportRows(unwrapExportList<ServerExportRecord>(response.data))
        : mapApplicationExportRows(unwrapExportList<ApplicationResponse>(response.data));
      const requestedRows = mappedRows.filter((item) => selectedIds.includes(item.id));
      const exportData = selectExportColumns(requestedRows, columns, selectedColumns);

      // Step 5: File Generation
      const baseFileName = exportBaseFileName(exportType);
      
      if (exportFormat === "excel") {
        await exportToExcel(exportData, baseFileName);
      } else {
        await exportToCSV(exportData, baseFileName);
      }

      toast.success(`${exportFormat.toUpperCase()} export generated successfully!`);
      
      // Step 6: Cleanup
      disableSelectionMode();
    } catch (err: unknown) {
      console.error("[Export Error]", err);
      toast.error(getErrorMessage(err, "Failed to generate export file."));
    } finally {
      setIsExporting(false);
    }
  };

  /**
   * "Export all matching rows": walk every page of the list route with the catalog filters, keep
   * the rows the table's browser filters keep, and write them through the export mappers.
   */
  const handleExportAll = async () => {
    if (isExporting || isExportingAll) return;
    if (selectedColumns.length === 0) {
      toast.error("Please select at least one column to export.");
      return;
    }

    const controller = new AbortController();
    exportAllRun.current = controller;
    setIsExportingAll(true);
    const resource = exportType;
    const columnOptions = columns;
    const format = exportFormat;

    try {
      const rows = await fetchAllCatalogRows(resource, {
        view,
        ownerUserId: ownerFilter,
        labelIds,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      const tableFilters = tableFiltersRef.current;
      let visibleRows: (CatalogServer | CatalogApplication)[] = rows;
      if (tableFilters?.type === "servers") {
        visibleRows = filterServerRows(rows as CatalogServer[], tableFilters.filters);
      } else if (tableFilters?.type === "applications") {
        visibleRows = filterApplicationRows(rows as CatalogApplication[], tableFilters.filters);
      }
      if (visibleRows.length === 0) {
        toast.error("No matching rows to export for the current filters.");
        return;
      }

      const mappedRows = resource === "servers"
        ? mapServerExportRows(visibleRows as unknown as ServerExportRecord[])
        : mapApplicationExportRows(visibleRows as ApplicationResponse[]);
      const exportData = selectExportColumns(mappedRows, columnOptions, selectedColumns);

      // A run stopped while the rows were being prepared writes no file.
      if (controller.signal.aborted) return;
      const baseFileName = exportBaseFileName(resource);
      if (format === "excel") {
        await exportToExcel(exportData, baseFileName);
      } else {
        await exportToCSV(exportData, baseFileName);
      }

      toast.success(`${format.toUpperCase()} export generated successfully!`);
      // Export mode ends the same way it does after "Export Now".
      disableSelectionMode();
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      console.error("[Export Error]", err);
      toast.error(getErrorMessage(err, "Failed to generate export file."));
    } finally {
      if (exportAllRun.current === controller) {
        exportAllRun.current = null;
        setIsExportingAll(false);
      }
    }
  };

  // A running "Export all matching rows" walk belongs to the tab, view and filters it started
  // under: a changed filter, another tab or leaving the page stops it without a file.
  useEffect(() => {
    if (!exportAllRun.current) return;
    exportAllRun.current.abort();
    exportAllRun.current = null;
    setIsExportingAll(false);
  }, [location.pathname, currentTab.type, view, ownerFilter, labelFilterKey]);

  useEffect(() => () => {
    exportAllRun.current?.abort();
  }, []);

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-background font-body p-3 md:p-6 pb-0 gap-3 md:gap-4">

      {/* ── Top Row: Tabs + Action Buttons ── */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">

        {/* Left: Tab Switcher */}
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-xl border border-border bg-surface p-1 shadow-sm">
          {inventoryTabs.map((tab) => (
            <NavLink
              key={tab.path}
              to={tab.path}
              onClick={(event) => {
                if (rowEditGuard.current?.()) event.preventDefault();
              }}
              className={({ isActive }) =>
                `flex items-center gap-2 text-sm transition-all duration-200 px-4 py-1.5 rounded-lg font-medium ${
                  isActive
                    ? "bg-primary text-primary-foreground shadow-md"
                    : "bg-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                }`
              }
            >
              {tab.icon}
              {tab.name}
            </NavLink>
          ))}
        </div>

        {/* Right: Action Buttons */}
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          {selectionPurpose === "export" ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 bg-primary/5 border border-primary/20 px-4 py-1.5 rounded-xl animate-in slide-in-from-right-4 duration-300">
              <div className="flex min-w-0 flex-col">
                <p className="text-[10px] text-primary-strong font-bold uppercase tracking-widest leading-none mb-0.5 font-label">Export Selection Mode</p>
                <p className="text-sm font-semibold text-foreground">
                  {selectedIds.length === 0 ? "Select rows to export..." : `${selectedIds.length} entities selected`}
                </p>
              </div>
              <div className="hidden h-8 w-[1px] bg-primary/20 mx-1 md:block" />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={disableSelectionMode}
                  className="px-4 h-[34px] text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportAll()}
                  disabled={isExporting || isExportingAll}
                  className="px-4 h-[34px] rounded-lg border border-border bg-surface text-sm font-semibold text-foreground hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isExportingAll ? "Exporting..." : "Export all matching rows"}
                </button>
                <button
                  onClick={handleExportNow}
                  disabled={selectedIds.length === 0 || isExporting || isExportingAll}
                  className="flex items-center gap-2 bg-primary hover:bg-primary/90 text-primary-foreground px-5 py-2 rounded-lg text-sm font-bold transition-all shadow-[0_0_20px_oklch(0.62_0.22_25/0.2)] disabled:opacity-50 disabled:shadow-none min-w-[140px] justify-center"
                >
                  {isExporting ? (
                    <div className="w-4 h-4 border-2 border-primary-foreground/30 border-t-primary-foreground rounded-full animate-spin" />
                  ) : (
                    <Download size={16} />
                  )}
                  {isExporting ? "Exporting..." : "Export Now"}
                </button>
              </div>
            </div>
          ) : selectionPurpose === "move" ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 bg-primary/5 border border-primary/20 px-4 py-1.5 rounded-xl animate-in slide-in-from-right-4 duration-300">
              <div className="flex min-w-0 flex-col">
                <p className="text-[10px] text-primary-strong font-bold uppercase tracking-widest leading-none mb-0.5 font-label">Move Selection Mode</p>{" "}
                <p className="text-sm font-semibold text-foreground">
                  {selectedIds.length === 0
                    ? "Select applications to move..."
                    : `${selectedIds.length} ${selectedIds.length === 1 ? "application" : "applications"} selected`}
                </p>
              </div>
              <div className="hidden h-8 w-[1px] bg-primary/20 mx-1 md:block" />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={disableSelectionMode}
                  className="px-4 h-[34px] text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (selectedIds.length > 0) setIsMoveDialogOpen(true);
                  }}
                  disabled={selectedIds.length === 0}
                  className="flex items-center gap-2 bg-primary hover:bg-primary/90 text-primary-foreground px-5 py-2 rounded-lg text-sm font-bold transition-all shadow-[0_0_20px_oklch(0.62_0.22_25/0.2)] disabled:opacity-50 disabled:shadow-none min-w-[140px] justify-center"
                >
                  <MoveRight size={16} />
                  Move to server
                </button>
              </div>
            </div>
          ) : currentTab.type === "external-services" ? (
            <button
              type="button"
              ref={recordServiceButtonRef}
              onClick={() => {
                if (canEditInventory) recordServiceOpener.current?.();
              }}
              disabled={!canEditInventory}
              title={!canEditInventory ? "You do not have permission to do this." : "Record service"}
              className={`px-4 h-9 rounded-lg text-sm font-bold flex items-center gap-2 transition-all ${
                canEditInventory
                  ? "bg-primary hover:bg-primary/90 text-primary-foreground shadow-[0_0_24px_oklch(0.62_0.22_25/0.35)] hover:shadow-[0_0_32px_oklch(0.62_0.22_25/0.5)]"
                  : "bg-primary/40 text-primary-foreground/60 cursor-not-allowed shadow-none"
              }`}
            >
              <Plus size={16} />
              Record service
            </button>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    if (canImport) setIsBulkImportOpen(true);
                  }}
                  disabled={!canImport}
                  title={!canImport ? "You do not have permission to do this." : "Import"}
                  className={`border px-3.5 h-9 rounded-lg text-sm font-semibold flex items-center gap-2 transition-all shadow-sm ${
                    canEditInventory
                      ? "bg-surface hover:bg-surface-hover border-border text-foreground ring-1 ring-transparent hover:ring-border"
                      : "bg-surface/50 border-border/50 text-muted-foreground/50 cursor-not-allowed"
                  }`}
                >
                  <Upload size={15} className="text-muted-foreground" />
                  Import
                </button>

                <div className="relative">
                  <button
                    onClick={() => setIsExportOpen(!isExportOpen)}
                    className="bg-surface hover:bg-surface-hover border border-border px-3.5 h-9 rounded-lg text-sm font-semibold flex items-center gap-2 text-foreground transition-all shadow-sm ring-1 ring-transparent hover:ring-border"
                  >
                    <Download size={15} className="text-muted-foreground" />
                    Export
                    <ChevronDown size={13} className="text-muted-foreground ml-0.5" />
                  </button>
                  {isExportOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setIsExportOpen(false)} />
                      <div className="absolute left-0 top-full mt-2 w-64 bg-surface border border-border rounded-lg shadow-xl overflow-hidden z-50 animate-in fade-in slide-in-from-top-2 duration-200 md:left-auto md:right-0">
                        <button
                          onClick={() => enableSelectionMode("excel")}
                          className="flex items-center w-full text-left px-4 py-3 hover:bg-background text-sm text-foreground transition-colors border-b border-border/50"
                        >
                          <Upload size={15} className="mr-3 text-success" />
                          Selective Excel Export (.xlsx)
                        </button>
                        <button
                          onClick={() => enableSelectionMode("csv")}
                          className="flex items-center w-full text-left px-4 py-3 hover:bg-background text-sm text-foreground transition-colors"
                        >
                          <FileText size={15} className="mr-3 text-primary-strong" />
                          Selective Raw Data (.csv)
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {currentTab.type === "applications" && (
                <button
                  type="button"
                  onClick={() => {
                    if (canEditInventory) startMoveSelection();
                  }}
                  disabled={!canEditInventory}
                  title={!canEditInventory ? "You do not have permission to do this." : "Move to server"}
                  className={`border px-3.5 h-9 rounded-lg text-sm font-semibold flex items-center gap-2 transition-all shadow-sm ${
                    canEditInventory
                      ? "bg-surface hover:bg-surface-hover border-border text-foreground ring-1 ring-transparent hover:ring-border"
                      : "bg-surface/50 border-border/50 text-muted-foreground/50 cursor-not-allowed"
                  }`}
                >
                  <MoveRight size={15} className="text-muted-foreground" />
                  Move to server
                </button>
              )}

              <div className="hidden h-5 w-px bg-border mx-1 md:block" />

              <button
                onClick={() => {
                  if (canEditInventory) setIsRegisterModalOpen(true);
                }}
                disabled={!canEditInventory}
                title={!canEditInventory ? "You do not have permission to do this." : "Register Entity"}
                className={`px-4 h-9 rounded-lg text-sm font-bold flex items-center gap-2 transition-all ${
                  canEditInventory
                    ? "bg-primary hover:bg-primary/90 text-primary-foreground shadow-[0_0_24px_oklch(0.62_0.22_25/0.35)] hover:shadow-[0_0_32px_oklch(0.62_0.22_25/0.5)]"
                    : "bg-primary/40 text-primary-foreground/60 cursor-not-allowed shadow-none"
                }`}
              >
                <Plus size={16} />
                Register Entity
              </button>
            </>
          )}
        </div>
      </div>

      {/* ── Unified Card: Filter Bar + Table ── */}
      <div className="flex-1 flex flex-col min-h-0 border border-border rounded-xl overflow-hidden">

        {/* Filter Bar — dark panel background, inside the card */}
        <div className="shrink-0 flex items-center gap-3 px-4 py-3 bg-surface border-b border-border">
          <div ref={setToolbarEl} className="flex min-w-0 flex-1 flex-wrap items-center gap-3" />
        </div>

        {/* Table Content */}
        <div className="flex-1 overflow-hidden flex flex-col relative bg-background min-h-0">
          <Outlet context={{ 
            onRefresh, 
            selectedIds, 
            onSelectRow, 
            onSelectAll, 
            isSelectionMode,
            selectionPurpose,
            selectedColumns,
            toggleColumn,
            toolbarEl,
            onOpenCreateDc: () => setIsCreateDcOpen(true),
            registerRowEditGuard,
            registerTableFilters,
            registerRecordService,
            recordServiceButtonRef,
          }} />
        </div>
      </div>


      {/* Modals */}
      {isBulkImportOpen && (
        <Suspense fallback={<div className="fixed inset-0 z-50 bg-background/80" aria-label="Loading import tools" />}>
          <BulkImportModal
            onClose={() => setIsBulkImportOpen(false)}
            onSuccess={onRefresh}
          />
        </Suspense>
      )}
      {isRegisterModalOpen && (
        <RegisterModal
          onClose={() => setIsRegisterModalOpen(false)}
          onSuccess={onRefresh}
          defaultMode={currentTab.type === "servers" ? "infra" : "app"}
        />
      )}
      {isCreateDcOpen && (
        <CreateDatacenterModal
          onClose={() => setIsCreateDcOpen(false)}
          onSuccess={() => {
            setIsCreateDcOpen(false);
            onRefresh();
          }}
        />
      )}
      {isMoveDialogOpen && (
        <MoveApplicationsDialog
          selectedIds={selectedIds}
          onClose={() => setIsMoveDialogOpen(false)}
          onMoved={handleMoved}
        />
      )}
    </div>
  );
}
