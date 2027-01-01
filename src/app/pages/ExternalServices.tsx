import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import axios from "axios";
import { Pencil, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { useInventoryContext } from "@/app/pages/InventoryLayout";
import { useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import {
  EXTERNAL_SERVICE_ENVIRONMENTS,
  EXTERNAL_SERVICE_KINDS,
  EXTERNAL_SERVICE_KIND_HINTS,
  type ExternalService,
  type ExternalServiceInput,
} from "@/features/external-services/api/externalServicesApi";
import { useExternalServices } from "@/features/external-services/api/useExternalServices";
import { ROW_SWITCH_NOTICE, useRowEdit } from "@/shared/hooks/useRowEdit";
import { FieldLabel } from "@/shared/ui/FieldLabel";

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
      <td className="px-4 py-3">
        <label htmlFor={fieldId("name")} className="sr-only">Name of {service.name}</label>
        <input
          id={fieldId("name")}
          value={draft.name}
          disabled={saving}
          onChange={(event) => onChange({ name: event.target.value })}
          className={CELL_FIELD}
        />
      </td>
      <td className="px-4 py-3">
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
      <td className="px-4 py-3">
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
      <td className="px-4 py-3">
        <label htmlFor={fieldId("provider")} className="sr-only">Provider of {service.name}</label>
        <input
          id={fieldId("provider")}
          value={draft.provider}
          disabled={saving}
          onChange={(event) => onChange({ provider: event.target.value })}
          className={CELL_FIELD}
        />
      </td>
      <td className="px-4 py-3">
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
      <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">{service.dependentApplicationCount} app(s)</td>
      <td className="px-4 py-3">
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
 * Third-party services the owner's catalog depends on, as the third Inventory tab. These have
 * no server or deployment of their own — they are recorded so dependency edges can point at
 * something outside the infrastructure.
 */
export function ExternalServices() {
  const { toolbarEl, registerRowEditGuard, registerRecordService, recordServiceButtonRef } = useInventoryContext();
  const { view } = useCatalogAccess();
  const mine = view === "mine";
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<ServiceDraft>(EMPTY_DRAFT);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const hadDialogOpen = useRef(false);
  /** The record request the open dialog owns; a switch to Shared with me retires it. */
  const createRunRef = useRef(0);
  const { services, status, create, update, remove } = useExternalServices(search, { enabled: mine });

  const firstFieldId = useCallback((id: string) => `row-${id}-name`, []);
  const editButtonId = useCallback((id: string) => `edit-${id}`, []);
  const { editor, dirty, message, open, change, cancel, save, onKeyDown } = useRowEdit<ExternalService, ServiceDraft>({
    toDraft,
    firstFieldId,
    editButtonId,
  });

  // The focus moves to Name when the dialog opens and back to the top row's button when it closes.
  useEffect(() => {
    if (dialogOpen) nameInputRef.current?.focus();
    else if (hadDialogOpen.current) recordServiceButtonRef.current?.focus();
    hadDialogOpen.current = dialogOpen;
  }, [dialogOpen, recordServiceButtonRef]);

  // The top row's Record service button opens this tab's dialog. A dialog opened now is a new
  // request: an earlier one that is still running cannot write into it.
  useEffect(() => {
    registerRecordService(() => {
      createRunRef.current += 1;
      setCreating(false);
      setCreateError(null);
      setDraft(EMPTY_DRAFT);
      setDialogOpen(true);
    });
    return () => registerRecordService(null);
  }, [registerRecordService]);

  // Shared with me keeps no dialog or open row: the switch closes both so a return to My
  // catalog starts from the closed state instead of bringing the old edit back. A request that
  // is still running when the switch happens is retired here; its answer is reported as a toast.
  useEffect(() => {
    if (mine) return;
    createRunRef.current += 1;
    setCreating(false);
    setDialogOpen(false);
    setDraft(EMPTY_DRAFT);
    setCreateError(null);
    setNotice(null);
    cancel();
  }, [mine, cancel]);

  // A save in flight cannot be cancelled, so the switch above leaves the row open. When the
  // save ends outside My catalog the row is closed; a refusal becomes an error toast because
  // the row that would show the reason is gone.
  useEffect(() => {
    if (mine || !editor || editor.saving) return;
    if (message && message !== ROW_SWITCH_NOTICE) toast.error(message);
    cancel();
    setNotice(null);
  }, [mine, editor, message, cancel]);

  // A changed row holds a tab click back with the existing notice, like the other tabs.
  useEffect(() => {
    const openId = editor?.row.id ?? null;
    if (!openId) {
      registerRowEditGuard(null);
      return;
    }
    registerRowEditGuard(() => {
      if (!dirty) return false;
      setNotice(ROW_SWITCH_NOTICE);
      return true;
    });
    return () => registerRowEditGuard(null);
  }, [editor?.row.id, dirty, registerRowEditGuard]);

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
    setNotice(null);
    open(service, { commit: submitRow, describeError: describeSaveError });
  };

  const changeDraft = (patch: Partial<ServiceDraft>) => {
    setNotice(null);
    change(patch);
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

    const run = ++createRunRef.current;
    setCreating(true);
    setCreateError(null);
    try {
      await create.mutateAsync(toPayload(draft, null));
      toast.success("External service recorded.");
      if (createRunRef.current === run) {
        setDialogOpen(false);
        setDraft(EMPTY_DRAFT);
      }
    } catch (error: unknown) {
      const reason = describeSaveError(error);
      // The switch to Shared with me, or a dialog opened since, retired this request: the form
      // that sent it is gone, so its refusal becomes a toast and the open dialog stays clean.
      if (createRunRef.current === run) setCreateError(reason);
      else toast.error(reason);
    } finally {
      if (createRunRef.current === run) setCreating(false);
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

  const rowMessage = message ?? notice;

  const searchBox = (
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
  );

  return (
    <>
      {toolbarEl && createPortal(searchBox, toolbarEl)}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <h1 className="sr-only">External services</h1>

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

        {!mine ? (
          <p className="p-6 text-sm text-muted-foreground">
            External services are not shared. Switch to My catalog to manage yours.
          </p>
        ) : (
          <>
            {status === "pending" && <p className="p-6 text-sm text-muted-foreground">Loading…</p>}
            {status === "error" && (
              <p className="p-6 text-sm text-destructive">External services could not be loaded.</p>
            )}
            {status === "success" && services.length === 0 && editor === null && (
              <p className="p-6 text-sm text-muted-foreground">
                No external services recorded yet. Add the third-party systems your applications call.
              </p>
            )}

            {(services.length > 0 || editor !== null) && (
              <div className="min-h-0 flex-1 overflow-auto">
                <table className="w-full min-w-[52rem] border-collapse text-left text-sm">
                  <thead className="sticky top-0 z-10 bg-panel shadow-sm outline outline-1 outline-border outline-offset-[-1px]">
                    <tr className="text-left">
                      <th className="px-4 py-3 font-label text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Name</th>
                      <th className="px-4 py-3 font-label text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Type</th>
                      <th className="px-4 py-3 font-label text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Endpoint</th>
                      <th className="px-4 py-3 font-label text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Provider</th>
                      <th className="px-4 py-3 font-label text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Environment</th>
                      <th className="whitespace-nowrap px-4 py-3 font-label text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Used by</th>
                      <th className="px-4 py-3" aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {/* An open row stays on screen even when the loaded list no longer holds it. */}
                    {editor && !services.some((service) => service.id === editor.row.id) && (
                      <ServiceRowEditor
                        key={editor.row.id}
                        service={editor.row}
                        draft={editor.draft}
                        saving={editor.saving}
                        message={rowMessage}
                        onChange={changeDraft}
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
                          message={rowMessage}
                          onChange={changeDraft}
                          onCancel={cancel}
                          onSave={() => void save()}
                          onKeyDown={onKeyDown}
                        />
                      ) : (
                        <tr key={service.id} className="border-b border-border/50">
                          <td className="px-4 py-3 font-medium text-foreground">{service.name}</td>
                          <td className="px-4 py-3 text-muted-foreground">{service.kind}</td>
                          <td className="px-4 py-3 text-muted-foreground">
                            {service.endpoint ?? "—"}
                            {service.port ? `:${service.port}` : ""}
                          </td>
                          <td className="px-4 py-3 text-muted-foreground">{service.provider ?? "—"}</td>
                          <td className="px-4 py-3 text-muted-foreground">{service.environment}</td>
                          <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">
                            {service.dependentApplicationCount} app(s)
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                id={editButtonId(service.id)}
                                onClick={() => startRowEdit(service)}
                                aria-label={`Edit ${service.name}`}
                                className="rounded-lg border border-border p-1.5 text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
                              >
                                <Pencil size={14} />
                              </button>
                              <button
                                type="button"
                                onClick={() => confirmDelete(service)}
                                aria-label={`Delete ${service.name}`}
                                className="rounded-lg border border-border p-1.5 text-destructive transition-colors hover:bg-surface-hover"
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
          </>
        )}
      </div>
    </>
  );
}
