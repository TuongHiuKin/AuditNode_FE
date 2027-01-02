import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import apiClient, { type Schemas } from "@/shared/api/client";
import { API_ENDPOINTS } from "@/config/endpoints";
import { PROBE_STATUSES, type ProbeStatus } from "@/shared/api/probeStatusTypes";
import { useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import type { CatalogApplication, CatalogLabel } from "@/shared/catalog/types";
import { ProbeStatusHistory } from "@/shared/ui/ProbeStatusHistory";
import { fetchAllCatalogRows } from "@/features/inventory/exportAllRows";
import { describeCheckedAt, describeLatency } from "@/features/dependency-graph/status/probeStatusView";
import {
  getProbeStatusSnapshot,
  loadProbeStatuses,
  subscribeToProbeStatuses,
} from "@/services/probeStatusStore";
import {
  RECENT_RESULT_WINDOW_MS,
  isRecentResult,
  systemVerdict,
  type SystemVerdict,
  type SystemVerdictSummary,
} from "@/features/system-health/systemVerdicts";

/**
 * The Systems page: one row per `project` business label of the catalog, worst first, with the
 * ports of the system when its row is opened. The page only reads: the status list comes from
 * the shared probe status store, is reloaded every 30 s while the tab is visible, and the
 * verdicts are worked out again as time passes.
 */

const STATUS_POLL_MS = 30_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const PROJECT_LABEL_KEY = "project";

type ConnectionDto = Schemas["ConnectionDto"];

interface DependencyMapData {
  connections?: ConnectionDto[] | null;
}

interface CatalogSnapshot {
  applications: CatalogApplication[];
  labels: CatalogLabel[];
}

interface SystemEntry {
  label: CatalogLabel;
  applications: CatalogApplication[];
  ports: ProbeStatus[];
  summary: SystemVerdictSummary;
}

const VERDICT_RANK: Record<SystemVerdict, number> = {
  Down: 0,
  "Partly down": 1,
  "Not enough data": 2,
  Working: 3,
};

type PortGroup = "failing" | "without-recent" | "working" | "not-monitored" | "no-port";

const PORT_GROUP_RANK: Record<PortGroup, number> = {
  failing: 0,
  "without-recent": 1,
  working: 2,
  "not-monitored": 3,
  "no-port": 4,
};

interface PortEntry {
  key: string;
  group: PortGroup;
  applicationName: string;
  port: ProbeStatus | null;
}

type Tone = "danger" | "warning" | "success" | "muted";

const TONE_DOT: Record<Tone, string> = {
  danger: "bg-danger",
  warning: "bg-warning",
  success: "bg-success",
  muted: "bg-muted-foreground/50",
};

const TONE_TEXT: Record<Tone, string> = {
  danger: "text-danger",
  warning: "text-warning",
  success: "text-success",
  muted: "text-muted-foreground",
};

const TONE_PILL: Record<Tone, string> = {
  danger: "border-danger/30 bg-danger/10",
  warning: "border-warning/30 bg-warning/10",
  success: "border-success/30 bg-success/10",
  muted: "border-border bg-surface",
};

const VERDICT_TONE: Record<SystemVerdict, Tone> = {
  Down: "danger",
  "Partly down": "warning",
  "Not enough data": "muted",
  Working: "success",
};

const PORT_TONE: Record<PortGroup, Tone> = {
  failing: "danger",
  "without-recent": "muted",
  working: "success",
  "not-monitored": "muted",
  "no-port": "muted",
};

function isProjectLabel(label: CatalogLabel): boolean {
  return label.kind === "business" && label.key.toLowerCase() === PROJECT_LABEL_KEY;
}

/**
 * A business label on an application carries no id, so the label row is matched by owner, key
 * (any letter case) and value; a shared label is also matched through `sharedLabelIds`.
 */
function appliesProjectLabel(app: CatalogApplication, label: CatalogLabel): boolean {
  const ownedOrShared =
    app.ownerUserId === label.ownerUserId || (app.sharedLabelIds ?? []).includes(label.id);
  if (!ownedOrShared) return false;

  return (app.labels ?? []).some(
    (appLabel) =>
      (appLabel.key ?? "").toLowerCase() === label.key.toLowerCase()
      && appLabel.value === label.value,
  );
}

function compareSystems(left: SystemEntry, right: SystemEntry): number {
  const byVerdict = VERDICT_RANK[left.summary.verdict] - VERDICT_RANK[right.summary.verdict];
  if (byVerdict !== 0) return byVerdict;
  const byName = left.label.value.localeCompare(right.label.value, undefined, { sensitivity: "base" });
  if (byName !== 0) return byName;
  return left.label.id.localeCompare(right.label.id);
}

function groupOf(port: ProbeStatus, now: number): PortGroup {
  if (!port.probeEnabled) return "not-monitored";
  if (!isRecentResult(port, now)) return "without-recent";
  if (port.status === PROBE_STATUSES.DOWN) return "failing";
  if (port.status === PROBE_STATUSES.UP) return "working";
  return "without-recent";
}

function applicationNameOf(app: CatalogApplication): string {
  return app.appName ?? app.appCode ?? "Application";
}

function buildPortEntries(system: SystemEntry, now: number): PortEntry[] {
  const portsByApp = new Map<string, ProbeStatus[]>();
  for (const port of system.ports) {
    const list = portsByApp.get(port.applicationId) ?? [];
    list.push(port);
    portsByApp.set(port.applicationId, list);
  }

  const entries: PortEntry[] = [];
  for (const app of system.applications) {
    const appId = app.id ?? "";
    const ports = portsByApp.get(appId) ?? [];
    if (ports.length === 0) {
      entries.push({
        key: `no-port-${appId}`,
        group: "no-port",
        applicationName: applicationNameOf(app),
        port: null,
      });
      continue;
    }
    for (const port of ports) {
      entries.push({
        key: port.portMappingId,
        group: groupOf(port, now),
        applicationName: applicationNameOf(app),
        port,
      });
    }
  }

  entries.sort((left, right) => {
    const byGroup = PORT_GROUP_RANK[left.group] - PORT_GROUP_RANK[right.group];
    if (byGroup !== 0) return byGroup;
    const byName = left.applicationName.localeCompare(right.applicationName, undefined, {
      sensitivity: "base",
    });
    if (byName !== 0) return byName;
    return (left.port?.portNumber ?? 0) - (right.port?.portNumber ?? 0);
  });
  return entries;
}

function stateWords(entry: PortEntry): string {
  switch (entry.group) {
    case "failing":
      return "Down";
    case "working":
      return "Up";
    case "not-monitored":
      return "Not monitored";
    case "no-port":
      return "not checked: no port";
    default:
      return "No recent result";
  }
}

/** Latency is shown only when the port has a fresh result that measured one. */
function showsLatency(entry: PortEntry): boolean {
  if (!entry.port) return false;
  if (entry.group === "without-recent" || entry.group === "not-monitored") return false;
  return entry.port.latencyMs !== null && entry.port.latencyMs !== undefined;
}

function dependentsOf(
  portMappingId: string,
  connections: readonly ConnectionDto[],
  applicationNameById: ReadonlyMap<string, string>,
): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const connection of connections) {
    if (connection.isRestricted) continue;
    if (connection.destinationPortMappingId !== portMappingId) continue;
    const sourceId = connection.sourceAppId;
    if (!sourceId || seen.has(sourceId)) continue;
    const sourceName = applicationNameById.get(sourceId);
    if (!sourceName) continue;
    seen.add(sourceId);
    names.push(sourceName);
  }
  return names.sort((left, right) => left.localeCompare(right, undefined, { sensitivity: "base" }));
}

function SystemsLoading() {
  return (
    <div className="p-4 md:p-6" role="status">
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        Loading systems…
      </p>
    </div>
  );
}

function SystemsError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="space-y-3 p-4 md:p-6">
      <p role="alert" className="text-sm text-danger">
        {message}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground hover:bg-surface-hover"
      >
        Try again
      </button>
    </div>
  );
}

export function Systems() {
  const access = useCatalogAccess();
  const queryClient = useQueryClient();
  const snapshot = useSyncExternalStore(
    subscribeToProbeStatuses,
    getProbeStatusSnapshot,
    getProbeStatusSnapshot,
  );
  const [statusSettled, setStatusSettled] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());

  const catalogEnabled = access.view === "mine" || access.sharedEnabled;

  // Both queries sit under `catalog` so an inventory change (a scan, a deletion) invalidates them,
  // and they are stale at once so opening the page reads them again.
  const catalogKey = useMemo(
    () => ["catalog", "system-health", access.principalId, access.view, "catalog"],
    [access.principalId, access.view],
  );
  const mapKey = useMemo(
    () => ["catalog", "system-health", access.principalId, access.view, "map"],
    [access.principalId, access.view],
  );

  const catalogQuery = useQuery<CatalogSnapshot>({
    queryKey: catalogKey,
    enabled: catalogEnabled,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      const [applications, labels] = await Promise.all([
        fetchAllCatalogRows("applications", {
          view: access.view,
          ownerUserId: null,
          labelIds: [],
          signal,
        }),
        fetchAllCatalogRows("labels", {
          view: access.view,
          ownerUserId: null,
          labelIds: [],
          signal,
        }),
      ]);
      return { applications, labels };
    },
  });

  const mapQuery = useQuery<DependencyMapData>({
    queryKey: mapKey,
    enabled: catalogEnabled,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      const response = await apiClient.get<DependencyMapData>(API_ENDPOINTS.TOPOLOGY.MAP, { signal });
      return response.data ?? { connections: [] };
    },
  });

  const reloadStatuses = useCallback(() => {
    void loadProbeStatuses()
      .catch(() => undefined)
      .finally(() => setStatusSettled(true));
  }, []);

  useEffect(() => {
    reloadStatuses();
  }, [reloadStatuses]);

  // While the page is open and the tab is visible the status list is reloaded every 30 s; a
  // hidden tab stops the timer, and becoming visible reloads at once and starts it again.
  useEffect(() => {
    if (!catalogEnabled) return undefined;

    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const start = () => {
      if (timer !== null) return;
      timer = setInterval(() => {
        void loadProbeStatuses().catch(() => undefined);
      }, STATUS_POLL_MS);
    };
    const handleVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        void loadProbeStatuses().catch(() => undefined);
        // The tab may have been away while the inventory changed: read the systems again and
        // keep the shown ones on screen while the requests run.
        void queryClient.refetchQueries({ queryKey: catalogKey }).catch(() => undefined);
        void queryClient.refetchQueries({ queryKey: mapKey }).catch(() => undefined);
        start();
      }
    };

    if (!document.hidden) start();
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [catalogEnabled, catalogKey, mapKey, queryClient]);

  // Time passing alone can turn a verdict: wake up just after the next result leaves the window,
  // and catch the clock up when the status list changed after a quiet spell.
  useEffect(() => {
    const current = Date.now();
    let nextDelay = Infinity;
    for (const row of snapshot.rows) {
      if (!row.probeEnabled || !row.checkedAt) continue;
      const checked = Date.parse(row.checkedAt);
      if (Number.isNaN(checked)) continue;
      const expiresAt = checked + RECENT_RESULT_WINDOW_MS + 1;
      if (expiresAt > current) nextDelay = Math.min(nextDelay, expiresAt - current);
    }
    if (current - now > 1000) nextDelay = 0;
    if (nextDelay === Infinity) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(nextDelay, MAX_TIMER_DELAY_MS));
    return () => clearTimeout(timer);
  }, [snapshot.rows, now]);

  const applications = catalogQuery.data?.applications ?? [];
  const labels = catalogQuery.data?.labels ?? [];
  const connections = mapQuery.data?.connections ?? [];
  const hasCatalogData = catalogQuery.data !== undefined;
  const catalogOutOfDate = catalogQuery.isError && hasCatalogData;
  // A failed map reload keeps the dependents that were already loaded.
  const mapFailed = mapQuery.isError && mapQuery.data === undefined;

  const applicationNameById = new Map<string, string>();
  for (const app of applications) {
    if (app.id) applicationNameById.set(app.id, applicationNameOf(app));
  }

  const systems: SystemEntry[] = labels
    .filter(isProjectLabel)
    .map((label) => {
      const apps = applications.filter((app) => appliesProjectLabel(app, label));
      const appIds = new Set(
        apps.map((app) => app.id).filter((id): id is string => typeof id === "string"),
      );
      const ports = snapshot.rows.filter((row) => appIds.has(row.applicationId));
      return { label, applications: apps, ports, summary: systemVerdict(ports, now) };
    })
    // A label whose applications were all deleted is not a system any more.
    .filter((system) => system.applications.length > 0)
    .sort(compareSystems);

  const statusUnavailable = statusSettled && snapshot.loadedAt === null && snapshot.stale;
  const statusStale = snapshot.loadedAt !== null && snapshot.stale;

  if (catalogQuery.isPending && !catalogQuery.isError) return <SystemsLoading />;
  if (!statusSettled) return <SystemsLoading />;
  if (catalogQuery.isError && !hasCatalogData) {
    return (
      <SystemsError
        message="The catalog could not be loaded."
        onRetry={() => {
          void catalogQuery.refetch();
        }}
      />
    );
  }
  if (statusUnavailable) {
    return <SystemsError message="The status list could not be loaded." onRetry={reloadStatuses} />;
  }

  const catalogOutOfDateBanner = catalogOutOfDate ? (
    <div
      role="status"
      className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground"
    >
      <span>The catalog is out of date.</span>
      <button
        type="button"
        onClick={() => {
          void catalogQuery.refetch();
          void mapQuery.refetch();
        }}
        className="rounded-md border border-border bg-panel px-2 py-1 text-xs font-medium text-foreground hover:bg-surface-hover"
      >
        Try again
      </button>
    </div>
  ) : null;

  if (systems.length === 0) {
    return (
      <div className="min-w-0 max-w-full space-y-2 p-4 md:p-6">
        <h1 className="text-lg font-semibold text-foreground">Systems</h1>
        {catalogOutOfDateBanner}
        <p className="text-sm text-muted-foreground">
          No project label yet. Run the scan command{" "}
          <code className="rounded bg-surface px-1 py-0.5 font-label text-foreground">
            scripts/project-scan/index.mjs
          </code>{" "}
          — it adds a project label to every scanned application, and each labeled project is
          listed here.
        </p>
      </div>
    );
  }

  const toggleSystem = (id: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="min-w-0 max-w-full space-y-4 p-4 md:p-6">
      <header className="min-w-0 space-y-1">
        <h1 className="text-lg font-semibold text-foreground">Systems</h1>
        <p className="text-xs text-muted-foreground">
          A TCP check shows that the port answers, not that the program works correctly. Any HTTP
          answer below 500 counts as up.
        </p>
      </header>

      {catalogOutOfDateBanner}

      {statusStale && (
        <div
          role="status"
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground"
        >
          <span>The status list is out of date.</span>
          <button
            type="button"
            onClick={reloadStatuses}
            className="rounded-md border border-border bg-panel px-2 py-1 text-xs font-medium text-foreground hover:bg-surface-hover"
          >
            Try again
          </button>
        </div>
      )}

      <ul className="min-w-0 space-y-2">
        {systems.map((system) => {
          const open = expanded.has(system.label.id);
          const panelId = `system-panel-${system.label.id}`;
          const entries = open ? buildPortEntries(system, now) : [];
          const verdictTone = VERDICT_TONE[system.summary.verdict];

          return (
            <li key={system.label.id} className="min-w-0 rounded-xl border border-border bg-panel">
              <button
                type="button"
                aria-expanded={open}
                aria-controls={open ? panelId : undefined}
                onClick={() => toggleSystem(system.label.id)}
                className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2.5 text-left hover:bg-surface-hover"
              >
                <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-foreground">
                  {open ? (
                    <ChevronDown size={14} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} aria-hidden="true" />
                  )}
                  <span className="truncate">{system.label.value}</span>
                </span>
                <span
                  data-verdict={system.summary.verdict}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-semibold ${TONE_PILL[verdictTone]} ${TONE_TEXT[verdictTone]}`}
                >
                  <span
                    data-tone-dot=""
                    aria-hidden="true"
                    className={`inline-block size-1.5 rounded-full ${TONE_DOT[verdictTone]}`}
                  />
                  {system.summary.verdict}
                </span>
                <span className="text-xs text-muted-foreground">
                  {`${system.summary.answering} of ${system.summary.monitored} ports answer`}
                </span>
                {system.summary.notMonitored > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {`${system.summary.notMonitored} not monitored`}
                  </span>
                )}
              </button>

              {open && (
                <div id={panelId} className="min-w-0 border-t border-border px-3 py-3">
                  <ul className="min-w-0 space-y-2">
                    {entries.map((entry) => {
                      const port = entry.port;
                      const dependents =
                        entry.group === "failing" && port
                          ? dependentsOf(port.portMappingId, connections, applicationNameById)
                          : [];

                      return (
                        <li
                          key={entry.key}
                          className="min-w-0 rounded-lg border border-border bg-surface px-3 py-2"
                        >
                          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
                            <span className="break-words font-semibold text-foreground">
                              {entry.applicationName}
                            </span>
                            {port ? (
                              <>
                                <span className="break-all text-muted-foreground">
                                  {port.serverHostname || "Unassigned server"}
                                </span>
                                <span className="break-all font-label text-muted-foreground">
                                  {port.serverIpAddress || "No IP address"}
                                </span>
                                <span className="font-label text-foreground">{port.portNumber}</span>
                                <span
                                  data-port-state={stateWords(entry)}
                                  className={`inline-flex items-center gap-1.5 font-semibold ${TONE_TEXT[PORT_TONE[entry.group]]}`}
                                >
                                  <span
                                    data-tone-dot=""
                                    aria-hidden="true"
                                    className={`inline-block size-1.5 rounded-full ${TONE_DOT[PORT_TONE[entry.group]]}`}
                                  />
                                  {stateWords(entry)}
                                </span>
                                {showsLatency(entry) && (
                                  <span className="font-label text-muted-foreground">
                                    {describeLatency(port.latencyMs)}
                                  </span>
                                )}
                                <span className="text-muted-foreground">
                                  {describeCheckedAt(port.checkedAt, now)}
                                </span>
                                {entry.group === "failing" && (
                                  <span className="text-danger">
                                    {port.changedAt
                                      ? `down since ${new Date(port.changedAt).toLocaleString()}`
                                      : "down since unknown"}
                                  </span>
                                )}
                              </>
                            ) : (
                              <span className="text-muted-foreground">not checked: no port</span>
                            )}
                          </div>

                          {port && (
                            <div className="mt-2 min-w-0 space-y-2">
                              {entry.group === "failing"
                                && (mapFailed ? (
                                  <p className="text-xs text-muted-foreground">
                                    The dependents could not be loaded.
                                  </p>
                                ) : dependents.length > 0 ? (
                                  <p className="break-words text-xs text-muted-foreground">
                                    {`Depends on this port: ${dependents.join(", ")}`}
                                  </p>
                                ) : null)}
                              <ProbeStatusHistory portMappingId={port.portMappingId} />
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
