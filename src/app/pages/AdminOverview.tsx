import { useLayoutEffect } from "react";
import { Link } from "react-router";
import { ArrowRight, LayoutDashboard, RefreshCw } from "lucide-react";
import { useHeader } from "@/app/hooks/useHeader";
import type { AuditLogEntry } from "@/features/admin-users/api/auditLog";
import type { AdminOverviewFigures } from "@/features/admin-users/api/adminOverview";
import { useAdminOverview } from "@/features/admin-users/api/useAdminOverview";
import { useRecentChanges } from "@/features/admin-users/api/useRecentChanges";
import { NO_DETAILS, auditActionWords, auditDetailsSentence } from "@/features/admin-users/auditLogText";
import { formatLocalTime } from "@/features/admin-users/auditLogTime";

const CARD = "min-w-0 rounded-xl border border-border bg-panel p-4";
const GROUP_TITLE = "font-display text-base font-semibold text-foreground";
const FIGURE =
  "flex min-w-0 items-baseline justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2";
const FIGURE_LABEL = "min-w-0 text-sm text-muted-foreground";
const FIGURE_VALUE = "shrink-0 font-display text-xl font-semibold";

function name(value: string | null): string {
  return value && value !== "" ? value : NO_DETAILS;
}

/** One figure: its label and its number sit together in one element. */
function Figure({ label, value, tone = "text-foreground" }: { label: string; value: number | string; tone?: string }) {
  return (
    <div className={FIGURE}>
      <span className={FIGURE_LABEL}>{label}</span>{" "}
      <span className={`${FIGURE_VALUE} ${tone}`}>{value}</span>
    </div>
  );
}

/** The three groups of figures: Users, Catalog and Ports. */
function FigureGroups({ figures }: { figures: AdminOverviewFigures | undefined }) {
  return (
    <div className="grid min-w-0 gap-5 lg:grid-cols-3">
      <section className={CARD}>
        <h2 className={GROUP_TITLE}>Users</h2>
        {figures && (
          <div className="mt-3 flex min-w-0 flex-col gap-2">
            <Link
              to="/admin/users"
              className={`${FIGURE} transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
            >
              <span className={FIGURE_LABEL}>Total</span>{" "}
              <span className={`${FIGURE_VALUE} text-foreground`}>{figures.users.total}</span>
            </Link>
            <Figure label="Administrators" value={figures.users.administrators} />
            <Figure label="Locked" value={figures.users.locked} />
          </div>
        )}
      </section>

      <section className={CARD}>
        <h2 className={GROUP_TITLE}>Catalog</h2>
        {figures && (
          <div className="mt-3 flex min-w-0 flex-col gap-2">
            <Figure label="Datacenters" value={figures.catalog.datacenters} />
            <Figure label="Servers" value={figures.catalog.servers} />
            <Figure label="Applications" value={figures.catalog.applications} />
            <Figure label="External services" value={figures.catalog.externalServices} />
            <Figure label="Dependencies" value={figures.catalog.dependencies} />
          </div>
        )}
      </section>

      <section className={CARD}>
        <h2 className={GROUP_TITLE}>Ports</h2>
        {figures && (
          <div className="mt-3 flex min-w-0 flex-col gap-2">
            <Figure label="Monitored" value={`${figures.ports.monitored} of ${figures.ports.total}`} />
            <Figure
              label="Up"
              value={figures.ports.up}
              tone={figures.ports.up > 0 ? "text-success" : "text-foreground"}
            />
            <Figure
              label="Down"
              value={figures.ports.down}
              tone={figures.ports.down > 0 ? "text-danger" : "text-foreground"}
            />
            <Figure label="Unknown" value={figures.ports.unknown} tone="text-muted-foreground" />
          </div>
        )}
      </section>
    </div>
  );
}

/**
 * The Overview page of the administration: the state of the installation in three groups of
 * figures and the last five administrative changes. The figures and the changes are two separate
 * requests, so each part loads and fails on its own.
 */
export function AdminOverview() {
  const { setHeader } = useHeader();
  const overview = useAdminOverview();
  const changes = useRecentChanges();
  // A failed request shows its error alone: old figures and their time never sit beside the error.
  const figures = overview.isError ? undefined : overview.data;
  const entries: AuditLogEntry[] = changes.data ?? [];

  // The breadcrumb is part of the page's first paint, so it is set before the browser paints.
  useLayoutEffect(() => {
    setHeader(
      ["ADMINISTRATION", "OVERVIEW"],
      "Overview",
      "The state of the installation at a glance.",
      <LayoutDashboard size={20} />,
    );
  }, [setHeader]);

  const refresh = () => {
    void overview.refetch();
    void changes.refetch();
  };

  return (
    <div className="flex h-full min-w-0 flex-col gap-5 overflow-auto bg-background p-4 md:p-8">
      <h1 className="sr-only">Overview</h1>

      <div className="flex w-full min-w-0 shrink-0 flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-sm text-muted-foreground">
          {figures ? `Figures from ${formatLocalTime(figures.generatedAt)}` : null}
        </p>
        <button
          type="button"
          onClick={refresh}
          className="flex h-9 shrink-0 items-center gap-2 rounded-lg border border-border bg-surface px-4 text-sm font-semibold text-foreground transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <RefreshCw size={16} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {overview.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading the figures...
        </p>
      ) : overview.isError || !figures ? (
        <p className="text-sm text-danger">Unable to load the figures.</p>
      ) : null}

      {(overview.isPending || figures) && <FigureGroups figures={figures} />}

      <section className={CARD}>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h2 className={GROUP_TITLE}>Recent changes</h2>
          <Link
            to="/admin/audit-log"
            className="inline-flex items-center gap-1 rounded-sm text-sm font-medium text-primary-strong hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            View audit log
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </div>

        {changes.isPending ? (
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            Loading recent changes...
          </p>
        ) : changes.isError ? (
          <p className="mt-3 text-sm text-danger">Unable to load the recent changes.</p>
        ) : entries.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No changes recorded yet.</p>
        ) : (
          <ul className="mt-3 flex min-w-0 flex-col gap-2">
            {entries.map((entry) => {
              const details = auditDetailsSentence(entry.action, entry.details);
              return (
                <li key={entry.id} className="min-w-0 rounded-lg border border-border bg-surface p-3">
                  <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm text-foreground">
                    <span className="font-semibold">{name(entry.actorUsername)}</span>
                    <span>{auditActionWords(entry.action)}</span>
                    <span className="text-muted-foreground">{name(entry.targetUsername)}</span>
                  </p>
                  <p className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                    {details !== NO_DETAILS && <span>{details}</span>}
                    <time dateTime={entry.at}>{formatLocalTime(entry.at)}</time>
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
