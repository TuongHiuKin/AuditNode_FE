import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import axios from "axios";
import { Cloud, Plus, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { useHeader } from "@/app/hooks/useHeader";
import {
  EXTERNAL_SERVICE_ENVIRONMENTS,
  EXTERNAL_SERVICE_KINDS,
  EXTERNAL_SERVICE_KIND_HINTS,
  type ExternalService,
  type ExternalServiceInput,
} from "@/features/external-services/api/externalServicesApi";
import { useExternalServices } from "@/features/external-services/api/useExternalServices";
import { useRowEdit } from "@/shared/hooks/useRowEdit";

type ServiceDraft = Record<
  "name" | "kind" | "environment" | "provider" | "endpoint" | "protocol" | "port",
  string
>;

const EMPTY_DRAFT: ServiceDraft = {
  name: "",
  kind: EXTERNAL_SERVICE_KINDS[0],
  environment: EXTERNAL_SERVICE_ENVIRONMENTS[0],
  provider: "",
  endpoint: "",
  protocol: "HTTPS",
  port: "",
};

const CELL_FIELD = "w-full min-w-0 rounded border border-border bg-background px-2 py-1";
const DIALOG_FIELD =
  "w-full rounded-lg border border-border bg-background p-2.5 text-sm text-foreground outline-none transition-all focus:border-primary focus:ring-1 focus:ring-primary";

/** The values offered for a choice, plus the row's stored value when it is not one of them. */
function optionsWith(suggested: readonly string[], stored: string): string[] {
  return stored && !suggested.includes(stored) ? [...suggested, stored] : [...suggested];
}

function kindText(kind: string): string {
  const hint = EXTERNAL_SERVICE_KIND_HINTS[kind as keyof typeof EXTERNAL_SERVICE_KIND_HINTS];
  return hint ? `${kind} (${hint})` : kind;
}

function toDraft(service: ExternalService): ServiceDraft {
  return {
    name: service.name,
    kind: service.kind,
    environment: service.environment,
    provider: service.provider ?? "",
    endpoint: service.endpoint ?? "",
    protocol: service.protocol ?? "",
    port: service.port?.toString() ?? "",
  };
}

function describeDraftProblem(draft: ServiceDraft): string | null {
  if (!draft.name.trim()) return "A name is required.";
  if (!draft.kind.trim()) return "A type is required.";
  if (!draft.environment.trim()) return "An environment is required.";
  const port = draft.port.trim();
  if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) {
    return "Port must be between 1 and 65535.";
  }
  return null;
}

/** The write payload. `notes` is the stored value, because this page has no notes field. */
function toPayload(draft: ServiceDraft, notes: string | null): ExternalServiceInput {
  return {
    name: draft.name.trim(),
    kind: draft.kind,
    environment: draft.environment,
    endpoint: draft.endpoint.trim() || null,
    provider: draft.provider.trim() || null,
    protocol: draft.protocol.trim() || null,
    port: draft.port.trim() ? Number(draft.port) : null,
    notes,
  };
}

function describeSaveError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    if (status === 409) return "You already recorded a service with this name.";
    if (status === 400) return "Check the required fields and the port range (1-65535).";
    return "Unable to save the external service.";
  }
  if (error instanceof Error && error.message) return error.message;
  return "Unable to save the external service.";
}

function FieldLabel({ htmlFor, name, required }: { htmlFor: string; name: string; required?: boolean }) {
  return (
    <label htmlFor={htmlFor} className="text-sm font-medium text-muted-foreground">
      {name}
      {required && <span aria-hidden="true" className="text-destructive"> *</span>}
    </label>
  );
}

interface RecordServiceDialogProps {
  draft: ServiceDraft;
  error: string | null;
  submitting: boolean;
  nameRef: RefObject<HTMLInputElement | null>;
  onChange: (patch: Partial<ServiceDraft>) => void;
  onClose: () => void;
  onSubmit: (event: FormEvent) => void;
}

/**
 * The record-service form in a dialog: the box, colours, spacing and footer follow the Register
 * dialog. It stays on screen while the request runs, and Escape closes it wherever the focus is.
 */
function RecordServiceDialog({
  draft,
  error,
  submitting,
  nameRef,
  onChange,
  onClose,
  onSubmit,
}: RecordServiceDialogProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="record-service-title"
        className="flex max-h-full w-full max-w-[32rem] flex-col rounded-xl border border-border bg-surface shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border p-5">
          <h2 id="record-service-title" className="font-display text-xl font-bold text-foreground">
            Record external service
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close"
            className="text-muted-foreground transition-colors hover:text-foreground focus:outline-none disabled:opacity-50"
          >
            <X size={24} />
          </button>
        </div>
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={onSubmit}>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
            {error && (
              <p role="alert" className="rounded-lg border border-danger/20 bg-danger/10 p-4 text-sm text-danger">
                {error}
              </p>
            )}
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="new-service-name" name="Name" required />
              <input
                ref={nameRef}
                id="new-service-name"
                autoComplete="off"
                disabled={submitting}
                placeholder="Stripe payments"
                value={draft.name}
                onChange={(event) => onChange({ name: event.target.value })}
                className={DIALOG_FIELD}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="new-service-kind" name="Type" required />
              <select
                id="new-service-kind"
                disabled={submitting}
                value={draft.kind}
                onChange={(event) => onChange({ kind: event.target.value })}
                className={DIALOG_FIELD}
              >
                {EXTERNAL_SERVICE_KINDS.map((kind) => (
                  <option key={kind} value={kind}>{kindText(kind)}</option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="new-service-environment" name="Environment" required />
              <select
                id="new-service-environment"
                disabled={submitting}
                value={draft.environment}
                onChange={(event) => onChange({ environment: event.target.value })}
                className={DIALOG_FIELD}
              >
                {EXTERNAL_SERVICE_ENVIRONMENTS.map((environment) => (
                  <option key={environment} value={environment}>{environment}</option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="new-service-provider" name="Provider" />
              <input
                id="new-service-provider"
                autoComplete="off"
                disabled={submitting}
                placeholder="Stripe, Inc."
                value={draft.provider}
                onChange={(event) => onChange({ provider: event.target.value })}
                className={DIALOG_FIELD}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="new-service-endpoint" name="Endpoint" />
              <input
                id="new-service-endpoint"
                autoComplete="off"
                disabled={submitting}
                placeholder="https://api.example.com"
                value={draft.endpoint}
                onChange={(event) => onChange({ endpoint: event.target.value })}
                className={DIALOG_FIELD}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="new-service-protocol" name="Protocol" />
              <input
                id="new-service-protocol"
                autoComplete="off"
                disabled={submitting}
                placeholder="HTTPS"
                value={draft.protocol}
                onChange={(event) => onChange({ protocol: event.target.value })}
                className={DIALOG_FIELD}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="new-service-port" name="Port" />
              <input
                id="new-service-port"
                type="number"
                inputMode="numeric"
                disabled={submitting}
                placeholder="443"
                value={draft.port}
                onChange={(event) => onChange({ port: event.target.value })}
                className={DIALOG_FIELD}
              />
            </div>
          </div>
          <div className="flex shrink-0 items-center justify-end gap-4 border-t border-border p-5">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="text-sm font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="w-48 whitespace-nowrap rounded-lg bg-primary px-5 py-2 text-sm font-medium text-primary-foreground shadow-lg shadow-primary/20 transition-colors hover:bg-primary/90 active:scale-95 disabled:opacity-50"
            >
              Record service
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

interface RowEditorProps {
  service: ExternalService;
  draft: ServiceDraft;
  saving: boolean;
  message: string | null;
  onChange: (patch: Partial<ServiceDraft>) => void;
  onCancel: () => void;
  onSave: () => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}

/** A service row turned into its fields in place, with Save and Cancel in the row. */
function ServiceRowEditor({ service, draft, saving, message, onChange, onCancel, onSave, onKeyDown }: RowEditorProps) {
  const fieldId = (field: string) => `row-${service.id}-${field}`;
  return (
    <tr className="border-b border-border/50 bg-panel/40 align-top" onKeyDown={onKeyDown}>
      <td className="py-2 pr-2">
        <label htmlFor={fieldId("name")} className="sr-only">Name of {service.name}</label>
        <input
          id={fieldId("name")}
          value={draft.name}
          disabled={saving}
          onChange={(event) => onChange({ name: event.target.value })}
          className={CELL_FIELD}
        />
      </td>
      <td className="py-2 pr-2">
        <label htmlFor={fieldId("kind")} className="sr-only">Type of {service.name}</label>
        <select
          id={fieldId("kind")}
          value={draft.kind}
          disabled={saving}
          onChange={(event) => onChange({ kind: event.target.value })}
          className={CELL_FIELD}
        >
          {optionsWith(EXTERNAL_SERVICE_KINDS, draft.kind).map((kind) => (
            <option key={kind} value={kind}>{kindText(kind)}</option>
          ))}
        </select>
      </td>
      <td className="py-2 pr-2">
        <div className="flex gap-1">
          <div className="min-w-0 flex-1">
            <label htmlFor={fieldId("endpoint")} className="sr-only">Endpoint of {service.name}</label>
            <input
              id={fieldId("endpoint")}
              value={draft.endpoint}
              disabled={saving}
              onChange={(event) => onChange({ endpoint: event.target.value })}
              className={CELL_FIELD}
            />
          </div>
          <div className="w-[5rem] shrink-0">
            <label htmlFor={fieldId("protocol")} className="sr-only">Protocol of {service.name}</label>
            <input
              id={fieldId("protocol")}
              value={draft.protocol}
              disabled={saving}
              onChange={(event) => onChange({ protocol: event.target.value })}
              className={CELL_FIELD}
            />
          </div>
          <div className="w-[4.5rem] shrink-0">
            <label htmlFor={fieldId("port")} className="sr-only">Port of {service.name}</label>
            <input
              id={fieldId("port")}
              type="number"
              min={1}
              max={65535}
              value={draft.port}
              disabled={saving}
              onChange={(event) => onChange({ port: event.target.value })}
              className={CELL_FIELD}
            />
          </div>
        </div>
      </td>
      <td className="py-2 pr-2">
        <label htmlFor={fieldId("provider")} className="sr-only">Provider of {service.name}</label>
        <input
          id={fieldId("provider")}
          value={draft.provider}
          disabled={saving}
          onChange={(event) => onChange({ provider: event.target.value })}
          className={CELL_FIELD}
        />
      </td>
      <td className="py-2 pr-2">
        <label htmlFor={fieldId("environment")} className="sr-only">Environment of {service.name}</label>
        <select
          id={fieldId("environment")}
          value={draft.environment}
          disabled={saving}
          onChange={(event) => onChange({ environment: event.target.value })}
          className={CELL_FIELD}
        >
          {optionsWith(EXTERNAL_SERVICE_ENVIRONMENTS, draft.environment).map((environment) => (
            <option key={environment} value={environment}>{environment}</option>
          ))}
        </select>
      </td>
      <td className="pb-2 pr-4 pt-[0.8125rem] whitespace-nowrap text-muted-foreground">{service.dependentApplicationCount} app(s)</td>
      <td className="py-2">
        <div className="flex flex-col items-end gap-1">
          {message && <p role="alert" className="text-right text-xs text-destructive">{message}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onSave}
              className="rounded border border-primary bg-primary px-2 py-1 font-semibold text-primary-foreground disabled:opacity-50"
            >
              Save
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={onCancel}
              className="rounded border border-border px-2 py-1 disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      </td>
    </tr>
  );
}

/**
 * Third-party services the owner's catalog depends on. These have no server or
 * deployment of their own — they are recorded so dependency edges can point at
 * something outside the infrastructure.
 */
export function ExternalServices() {
  const { setHeader } = useHeader();
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<ServiceDraft>(EMPTY_DRAFT);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const recordButtonRef = useRef<HTMLButtonElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const hadDialogOpen = useRef(false);
  const { services, status, create, update, remove } = useExternalServices(search);

  const firstFieldId = useCallback((id: string) => `row-${id}-name`, []);
  const editButtonId = useCallback((id: string) => `edit-${id}`, []);
  const { editor, message, open, change, cancel, save, onKeyDown } = useRowEdit<ExternalService, ServiceDraft>({
    toDraft,
    firstFieldId,
    editButtonId,
  });

  useEffect(() => {
    setHeader(
      ["INFRASTRUCTURE", "EXTERNAL SERVICES"],
      "External services",
      "Third-party services this catalog depends on.",
      <Cloud size={20} />,
    );
  }, [setHeader]);

  // The focus moves to Name when the dialog opens and back to its button when it closes.
  useEffect(() => {
    if (dialogOpen) nameInputRef.current?.focus();
    else if (hadDialogOpen.current) recordButtonRef.current?.focus();
    hadDialogOpen.current = dialogOpen;
  }, [dialogOpen]);

  const submitRow = useCallback(
    async (service: ExternalService, rowDraft: ServiceDraft) => {
      const problem = describeDraftProblem(rowDraft);
      if (problem) throw new Error(problem);
      // The stored notes travel back unchanged: the row has no field for them.
      await update.mutateAsync({ id: service.id, input: toPayload(rowDraft, service.notes) });
    },
    [update],
  );

  const startRowEdit = (service: ExternalService) => {
    open(service, { commit: submitRow, describeError: describeSaveError });
  };

  const openDialog = () => {
    setCreateError(null);
    setDraft(EMPTY_DRAFT);
    setDialogOpen(true);
  };

  /** Closing empties the form; it waits while the request runs. */
  const closeDialog = useCallback(() => {
    if (creating) return;
    setDialogOpen(false);
    setDraft(EMPTY_DRAFT);
    setCreateError(null);
  }, [creating]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    const problem = describeDraftProblem(draft);
    if (problem) {
      setCreateError(problem);
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      await create.mutateAsync(toPayload(draft, null));
      setDialogOpen(false);
      setDraft(EMPTY_DRAFT);
      toast.success("External service recorded.");
    } catch (error: unknown) {
      setCreateError(describeSaveError(error));
    } finally {
      setCreating(false);
    }
  };

  const confirmDelete = async (service: ExternalService) => {
    const warning = service.dependentApplicationCount > 0
      ? `Delete "${service.name}"? ${service.dependentApplicationCount} application(s) depend on it and those dependencies will be removed.`
      : `Delete "${service.name}"?`;
    if (!window.confirm(warning)) return;
    try {
      await remove.mutateAsync(service.id);
      toast.success("External service deleted.");
      if (editor?.row.id === service.id) cancel();
    } catch {
      toast.error("Unable to delete the external service.");
    }
  };

  return (
    <div className="flex flex-col gap-5 bg-background p-8">
      <h1 className="sr-only">External services</h1>

      <div className="flex w-full min-w-0 shrink-0 flex-wrap items-center justify-between gap-3">
        <label className="relative w-full min-w-0 sm:w-[20rem] sm:shrink-0">
          <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
          <span className="sr-only">Search external services</span>
          <input
            aria-label="Search external services"
            placeholder="Search name, kind or provider"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="h-9 w-full min-w-0 rounded-lg border border-border bg-surface pl-9 pr-3 text-sm"
          />
        </label>

        <button
          type="button"
          ref={recordButtonRef}
          onClick={openDialog}
          className="ml-auto flex h-9 shrink-0 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground shadow-[0_0_24px_oklch(0.62_0.22_25/0.35)] transition-all hover:bg-primary/90 hover:shadow-[0_0_32px_oklch(0.62_0.22_25/0.5)]"
        >
          <Plus size={16} />
          Record service
        </button>
      </div>

      {dialogOpen && (
        <RecordServiceDialog
          draft={draft}
          error={createError}
          submitting={creating}
          nameRef={nameInputRef}
          onChange={(patch) => {
            setCreateError(null);
            setDraft((current) => ({ ...current, ...patch }));
          }}
          onClose={closeDialog}
          onSubmit={(event) => void submit(event)}
        />
      )}

      {status === "pending" && <p className="text-sm text-muted-foreground">Loading…</p>}
      {status === "error" && <p className="text-sm text-destructive">External services could not be loaded.</p>}
      {status === "success" && services.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No external services recorded yet. Add the third-party systems your applications call.
        </p>
      )}

      {(services.length > 0 || editor !== null) && (
        <div className="w-full min-w-0 overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-muted-foreground">
                <th className="py-2">Name</th>
                <th className="py-2">Type</th>
                <th className="py-2">Endpoint</th>
                <th className="py-2">Provider</th>
                <th className="py-2">Environment</th>
                <th className="py-2 whitespace-nowrap">Used by</th>
                <th className="py-2" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {/* An open row stays on screen even when the loaded list no longer holds it. */}
              {editor && !services.some((service) => service.id === editor.row.id) && (
                <ServiceRowEditor
                  key={editor.row.id}
                  service={editor.row}
                  draft={editor.draft}
                  saving={editor.saving}
                  message={message}
                  onChange={change}
                  onCancel={cancel}
                  onSave={() => void save()}
                  onKeyDown={onKeyDown}
                />
              )}
              {services.map((service) =>
                editor?.row.id === service.id ? (
                  <ServiceRowEditor
                    key={service.id}
                    service={editor.row}
                    draft={editor.draft}
                    saving={editor.saving}
                    message={message}
                    onChange={change}
                    onCancel={cancel}
                    onSave={() => void save()}
                    onKeyDown={onKeyDown}
                  />
                ) : (
                  <tr key={service.id} className="border-b border-border/50">
                    <td className="py-2 font-medium">{service.name}</td>
                    <td className="py-2">{service.kind}</td>
                    <td className="py-2 text-muted-foreground">
                      {service.endpoint ?? "—"}
                      {service.port ? `:${service.port}` : ""}
                    </td>
                    <td className="py-2">{service.provider ?? "—"}</td>
                    <td className="py-2">{service.environment}</td>
                    <td className="py-2 whitespace-nowrap">{service.dependentApplicationCount} app(s)</td>
                    <td className="py-2">
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          id={editButtonId(service.id)}
                          onClick={() => startRowEdit(service)}
                          className="rounded border border-border px-2 py-1"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => confirmDelete(service)}
                          aria-label={`Delete ${service.name}`}
                          className="rounded border border-border px-2 py-1 text-destructive"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
