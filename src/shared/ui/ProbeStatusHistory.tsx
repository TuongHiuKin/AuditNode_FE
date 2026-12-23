import { useEffect, useState } from "react";
import { ArrowRight, ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { ProbeStatusService, probeErrorStatus } from "@/services/probeStatusService";
import type { ProbeStatusHistoryEntry } from "@/shared/api/probeHistoryTypes";

interface ProbeStatusHistoryProps {
  /** The port mapping whose transitions are listed; nothing is requested until the list is opened. */
  portMappingId: string;
}

/**
 * The status changes the probe recorded for one port mapping inside the server's retention
 * window, newest first. The list is fetched only when the reader opens it, and a closed list or a
 * unmount cancels the request, so a panel the reader left never keeps a response alive.
 */
export function ProbeStatusHistory({ portMappingId }: ProbeStatusHistoryProps) {
  const [open, setOpen] = useState(false);
  const [changes, setChanges] = useState<ProbeStatusHistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // A new port mapping never shows the answer that belonged to the previous one.
  useEffect(() => {
    setChanges(null);
    setError(null);
  }, [portMappingId]);

  useEffect(() => {
    if (!open || !portMappingId) return;

    const controller = new AbortController();
    setLoading(true);
    setChanges(null);
    setError(null);

    ProbeStatusService.getHistory(portMappingId, controller.signal)
      .then((entries) => {
        if (controller.signal.aborted) return;
        setChanges(sortNewestFirst(entries));
      })
      .catch((cause: unknown) => {
        // A cancelled read is the reader's own doing, not a failure worth a sentence.
        if (controller.signal.aborted) return;
        setError(
          probeErrorStatus(cause) === 404
            ? "This port mapping is no longer available."
            : "The status history could not be loaded.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [open, portMappingId]);

  if (!portMappingId) return null;

  const panelId = `probe-status-history-${portMappingId}`;

  return (
    <div className="space-y-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((current) => !current)}
        className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-muted-foreground hover:text-foreground font-label"
      >
        {open ? (
          <ChevronDown size={12} aria-hidden="true" />
        ) : (
          <ChevronRight size={12} aria-hidden="true" />
        )}
        Status history
      </button>

      {open && (
        <div id={panelId}>
          {loading && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground font-label">
              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              Loading status history…
            </p>
          )}

          {!loading && error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}

          {!loading && !error && changes?.length === 0 && (
            <p className="text-xs text-muted-foreground">
              No status changes in the retention window.
            </p>
          )}

          {!loading && !error && changes !== null && changes.length > 0 && (
            <ol className="space-y-1.5">
              {changes.map((change) => (
                <li
                  key={`${change.at}-${change.oldStatus}-${change.newStatus}`}
                  className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 py-2"
                >
                  <span className="flex items-center gap-1.5 text-xs uppercase font-label">
                    <span className="text-muted-foreground">{change.oldStatus}</span>
                    <ArrowRight size={11} aria-hidden="true" className="text-primary-strong" />
                    <span className="sr-only">to</span>
                    <span className="font-bold text-foreground">{change.newStatus}</span>
                  </span>
                  <time
                    dateTime={new Date(change.at).toISOString()}
                    className="text-[10px] text-muted-foreground font-label"
                  >
                    {new Date(change.at).toLocaleString()}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}

/** The API documents newest first; sorting here keeps the list right whichever order arrives. */
function sortNewestFirst(entries: ProbeStatusHistoryEntry[]): ProbeStatusHistoryEntry[] {
  return [...entries].sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
}
