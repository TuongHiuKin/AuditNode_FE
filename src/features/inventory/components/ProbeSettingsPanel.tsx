import { useEffect, useState } from "react";
import { Activity, Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import {
  PROBE_KINDS,
  hasNeverBeenChecked,
  type ProbeKind,
  type ProbeStatus,
} from "@/shared/api/probeStatusTypes";
import {
  ProbeStatusService,
  probeErrorStatus,
  probeSettingsErrorMessage,
} from "@/services/probeStatusService";
import { ProbeStatusHistory } from "@/shared/ui/ProbeStatusHistory";

interface ProbeSettingsPanelProps {
  /** The deployment the drawer has selected; nothing is shown until one is chosen. */
  portMappingId: string | null;
}

/**
 * Probe settings for one port mapping: enable it, choose TCP or HTTP, and give the path an HTTP
 * check requests. The API decides who may change it, so the controls are only rendered when
 * `canEdit` comes back true for this mapping.
 */
export function ProbeSettingsPanel({ portMappingId }: ProbeSettingsPanelProps) {
  const [row, setRow] = useState<ProbeStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [kind, setKind] = useState<ProbeKind>(PROBE_KINDS.TCP);
  const [httpPath, setHttpPath] = useState("");

  useEffect(() => {
    if (!portMappingId) {
      setRow(null);
      setMessage(null);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setMessage(null);

    ProbeStatusService.getStatuses(controller.signal)
      .then((rows) => {
        if (cancelled) return;
        const found = rows.find((candidate) => candidate.portMappingId === portMappingId) ?? null;
        setRow(found);
        if (found) applyStored(found);
      })
      .catch(() => {
        if (!cancelled) setMessage("The probe settings could not be loaded.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };

    function applyStored(stored: ProbeStatus) {
      setEnabled(stored.probeEnabled);
      setKind(stored.probeKind === PROBE_KINDS.HTTP ? PROBE_KINDS.HTTP : PROBE_KINDS.TCP);
      setHttpPath(stored.probeHttpPath ?? "");
    }
  }, [portMappingId]);

  const save = async () => {
    if (!row) return;

    const trimmedPath = httpPath.trim();
    if (kind === PROBE_KINDS.HTTP && trimmedPath.length > 0 && !trimmedPath.startsWith("/")) {
      setMessage("An HTTP path must start with a slash.");
      return;
    }

    setMessage(null);
    setSaving(true);
    try {
      const updated = await ProbeStatusService.updateSettings(row.portMappingId, {
        enabled,
        kind,
        httpPath: kind === PROBE_KINDS.HTTP ? trimmedPath || null : null,
      });
      setRow(updated);
      setEnabled(updated.probeEnabled);
      setKind(updated.probeKind === PROBE_KINDS.HTTP ? PROBE_KINDS.HTTP : PROBE_KINDS.TCP);
      setHttpPath(updated.probeHttpPath ?? "");
      toast.success("Probe settings saved");
    } catch (error) {
      setMessage(probeSettingsErrorMessage(probeErrorStatus(error)));
    } finally {
      setSaving(false);
    }
  };

  if (!portMappingId) return null;

  if (loading) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground font-label">
        <Loader2 className="h-3 w-3 animate-spin" /> Loading probe settings…
      </p>
    );
  }

  if (!row) {
    return message ? (
      <p role="alert" className="text-xs text-muted-foreground">
        {message}
      </p>
    ) : null;
  }

  return (
    <div className="rounded-lg border border-border bg-panel/50 p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Activity size={14} className="text-primary-strong" aria-hidden="true" />
        <h4 className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground font-label">
          Probe status
        </h4>
        <span className="ml-auto text-[10px] font-label uppercase text-muted-foreground">
          {row.status}
        </span>
      </div>

      {row.canEdit ? (
        <>
          <label className="flex items-center gap-2 text-sm text-foreground/80 cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
              className="w-4 h-4 text-primary-strong bg-surface border-border focus:ring-primary"
            />
            Enable probing
          </label>

          <div>
            <label
              htmlFor="probeKind"
              className="block text-xs font-bold text-foreground uppercase mb-2 font-label"
            >
              Protocol
            </label>
            <select
              id="probeKind"
              value={kind}
              onChange={(event) => setKind(event.target.value as ProbeKind)}
              className="w-full bg-surface border border-border rounded-lg p-2.5 text-sm text-foreground focus:ring-1 focus:ring-primary outline-none"
            >
              <option value={PROBE_KINDS.TCP}>TCP</option>
              <option value={PROBE_KINDS.HTTP}>HTTP</option>
            </select>
          </div>

          {kind === PROBE_KINDS.HTTP && (
            <div>
              <label
                htmlFor="probeHttpPath"
                className="block text-xs font-bold text-foreground uppercase mb-2 font-label"
              >
                HTTP path
              </label>
              <input
                id="probeHttpPath"
                type="text"
                value={httpPath}
                onChange={(event) => setHttpPath(event.target.value)}
                placeholder="/health"
                className="w-full bg-surface border border-border rounded-lg p-2.5 text-sm text-foreground focus:ring-1 focus:ring-primary outline-none"
              />
            </div>
          )}

          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-primary-strong px-3 py-2 text-xs font-bold uppercase tracking-wide text-white disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Save className="h-3 w-3" aria-hidden="true" />}
            Save probe settings
          </button>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          Probing is {row.probeEnabled ? "on" : "off"}; only the owner or an editor can change it.
        </p>
      )}

      {row.probeEnabled && hasNeverBeenChecked(row) && (
        <p className="text-xs text-muted-foreground">
          This address has not been checked yet. It may be outside the probe address ranges the
          administrator allows.
        </p>
      )}

      {row.probeEnabled && <ProbeStatusHistory portMappingId={row.portMappingId} />}

      {message && (
        <p role="alert" className="text-xs text-danger">
          {message}
        </p>
      )}
    </div>
  );
}
