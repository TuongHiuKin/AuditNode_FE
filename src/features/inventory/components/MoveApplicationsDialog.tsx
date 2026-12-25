import { useEffect, useId, useMemo, useRef, useState } from "react";
import { MoveRight, X } from "lucide-react";
import { toast } from "sonner";
import { Combobox, type ComboboxOption } from "@/shared/ui/Combobox";
import { Portal } from "@/shared/ui/Portal";
import { useCatalogPages } from "@/features/catalog/api/useCatalogPages";
import type { CatalogApplication, CatalogServer } from "@/features/catalog/api/catalogApi";
import { ApplicationService } from "@/services/applicationService";
import { getErrorMessage } from "@/shared/utils/errorUtils";
import type {
  MoveDeploymentItemRequest,
  MoveDeploymentItemResult,
} from "@/shared/api/applicationTypes";

/**
 * Moving the deployments of the selected applications to another server in one step.
 *
 * The dialog lists every deployment of the selected applications, offers the servers of the same
 * catalog the user may edit, asks the preview endpoint for the ports of the chosen rows after a
 * short delay, says each conflict in words in its row and sends one move request for them all.
 * A move the server refuses with 409 keeps the dialog open and shows the conflicts of the answer.
 */

const PREVIEW_DELAY_MS = 300;
const MAX_MOVE_ITEMS = 200;
const MIN_PORT = 1;
const MAX_PORT = 65535;
const PORT_RANGE_MESSAGE = `Enter a port between ${MIN_PORT} and ${MAX_PORT}.`;
const NOTHING_MOVED_MESSAGE = "Nothing was moved. Check the conflicts and try again.";
const PREVIEW_FAILED_MESSAGE = "The target ports could not be checked.";
const MOVE_FAILED_MESSAGE = "The deployments could not be moved.";
const SERVERS_FAILED_MESSAGE = "The servers could not be loaded.";
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

type DeploymentChoice = {
  portMappingId: string;
  applicationId: string;
  applicationName: string;
  presentHostname: string;
  presentPort: number;
  /** An application with one deployment moves it unless the user says otherwise. */
  chosenByDefault: boolean;
};

type DialogEntry =
  | { kind: "deployment"; choice: DeploymentChoice }
  | { kind: "undeployed"; appId: string; appName: string };

type PreviewState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "failed"; message: string }
  | { status: "done"; items: MoveDeploymentItemResult[]; key: string };

export interface MoveApplicationsDialogProps {
  selectedIds: string[];
  /** Closes the dialog and leaves the selection as it was. */
  onClose: () => void;
  /** Called after a move that worked: the dialog closes and the selection ends. */
  onMoved: () => void;
}

/** The port text as a number while it names a port of the protocol range, otherwise null. */
function parsePort(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= MIN_PORT && value <= MAX_PORT ? value : null;
}

/** The deployments of the 409 answer, or null for any other failure. */
function conflictItemsOf(error: unknown): MoveDeploymentItemResult[] | null {
  if (typeof error !== "object" || error === null) return null;
  const response = (error as { response?: { status?: number; data?: { items?: unknown } } }).response;
  if (response?.status !== 409 || !Array.isArray(response.data?.items)) return null;
  return response.data.items as MoveDeploymentItemResult[];
}

function conflictSentence(item: MoveDeploymentItemResult, fallbackPort: number | null): string {
  const port = item.targetPort ?? fallbackPort ?? 0;
  if (item.conflict === "port_in_use") {
    return item.conflictApplicationName
      ? `Port ${port} is used by ${item.conflictApplicationName} on this server`
      : `Port ${port} is used by another application on this server`;
  }
  if (item.conflict === "duplicate_in_request") return "Another application in this move uses the same port";
  if (item.conflict === "already_on_target") return "Already on this server";
  return "This deployment cannot be moved.";
}

export function MoveApplicationsDialog({ selectedIds, onClose, onMoved }: MoveApplicationsDialogProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const serverFieldId = `${baseId}-target-server`;

  const appsQuery = useCatalogPages("applications");
  const {
    items: serverItems,
    hasNextPage: serversHaveMore,
    isFetchingNextPage: serversFetchingMore,
    isFetchNextPageError: serversNextFailed,
    isLoading: serversLoading,
    isError: serversFailed,
    error: serversError,
    fetchNextPage: fetchNextServerPage,
    refetch: refetchServers,
  } = useCatalogPages("servers", { ignoreLabelFilter: true });

  const [targetServerId, setTargetServerId] = useState("");
  const [serverText, setServerText] = useState("");
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const [ports, setPorts] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<PreviewState>({ status: "idle" });
  const [refused, setRefused] = useState<MoveDeploymentItemResult[] | null>(null);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  const sequence = useRef(0);
  const movingRef = useRef(false);
  const mountedRef = useRef(true);
  const dialogRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(
    typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null,
  );

  // Focus moves into the dialog while it is open and back to the button that opened it on close.
  useEffect(() => {
    mountedRef.current = true;
    const opener = openerRef.current;
    dialogRef.current?.focus();
    return () => {
      mountedRef.current = false;
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  // Escape closes the dialog unless a move is running, and Tab stays inside it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;

      if (event.key === "Escape") {
        if (movingRef.current) return;
        event.preventDefault();
        onClose();
        return;
      }

      if (event.key !== "Tab") return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
        .filter((element) => !element.hasAttribute("hidden") && element.getAttribute("aria-hidden") !== "true");
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!dialog.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && (active === first || active === dialog)) {
        event.preventDefault();
        last.focus();
        return;
      }
      if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // All pages of the server list are offered, loaded when the dialog opens.
  useEffect(() => {
    if (serversHaveMore && !serversFetchingMore && !serversNextFailed && !serversFailed) {
      void fetchNextServerPage();
    }
  }, [serversHaveMore, serversFetchingMore, serversNextFailed, serversFailed, fetchNextServerPage]);

  const entries = useMemo<DialogEntry[]>(() => {
    const byId = new Map<string, CatalogApplication>();
    for (const app of appsQuery.items as CatalogApplication[]) {
      if (app.id) byId.set(app.id, app);
    }
    const result: DialogEntry[] = [];
    for (const id of selectedIds) {
      const app = byId.get(id);
      if (!app) continue;
      const appId = app.id ?? id;
      const appName = app.appName ?? "";
      const deployments = (app.servers ?? []).filter((server) => Boolean(server.portMappingId));
      if (deployments.length === 0) {
        result.push({ kind: "undeployed", appId, appName });
        continue;
      }
      for (const deployment of deployments) {
        result.push({
          kind: "deployment",
          choice: {
            portMappingId: deployment.portMappingId ?? "",
            applicationId: appId,
            applicationName: appName,
            presentHostname: deployment.hostname ?? "",
            presentPort: Number(deployment.portNumber ?? 0),
            chosenByDefault: deployments.length === 1,
          },
        });
      }
    }
    return result;
  }, [appsQuery.items, selectedIds]);

  const deploymentChoices = useMemo(
    () => entries.flatMap((entry) => (entry.kind === "deployment" ? [entry.choice] : [])),
    [entries],
  );

  const isChosen = (choice: DeploymentChoice) => choices[choice.portMappingId] ?? choice.chosenByDefault;
  const portTextOf = (choice: DeploymentChoice) => ports[choice.portMappingId] ?? String(choice.presentPort);

  const chosenChoices = deploymentChoices.filter(isChosen);
  const chosenCount = chosenChoices.length;
  const overLimit = chosenCount > MAX_MOVE_ITEMS;
  const hasInvalidPort = chosenChoices.some((choice) => parsePort(portTextOf(choice)) === null);
  /** The chosen deployments in row order; the key changes whenever the request would. */
  const itemsKey = JSON.stringify(chosenChoices.map((choice) => ({
    portMappingId: choice.portMappingId,
    portNumber: parsePort(portTextOf(choice)),
  })));
  const canPreview = targetServerId !== "" && chosenCount > 0 && !overLimit && !hasInvalidPort;

  // A preview runs when the server, a chosen deployment or a port changes, after a short delay.
  // Its generation orders the answers: an older one never overwrites a newer one.
  useEffect(() => {
    const generation = ++sequence.current;
    setRefused(null);
    // A refusal belongs to the request that was refused: changing the request clears it.
    setMoveError(null);
    if (!canPreview) {
      setPreview({ status: "idle" });
      return;
    }
    setPreview({ status: "checking" });
    const timer = setTimeout(() => {
      const items = JSON.parse(itemsKey) as MoveDeploymentItemRequest[];
      ApplicationService.previewMoveDeployments({ targetServerId, items })
        .then((answer) => {
          if (sequence.current !== generation) return;
          setPreview({ status: "done", items: answer.items, key: itemsKey });
        })
        .catch((error: unknown) => {
          if (sequence.current !== generation) return;
          setPreview({ status: "failed", message: getErrorMessage(error, PREVIEW_FAILED_MESSAGE) });
        });
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [canPreview, targetServerId, itemsKey, retryToken]);

  const conflictByMapping = useMemo(() => {
    const map = new Map<string, MoveDeploymentItemResult>();
    const source = refused ?? (preview.status === "done" ? preview.items : []);
    for (const item of source) {
      if (item?.conflict) map.set(item.portMappingId, item);
    }
    return map;
  }, [refused, preview]);

  const hasConflict = conflictByMapping.size > 0;
  const previewAnswered = preview.status === "done" && preview.key === itemsKey;
  const canMove = !moving && targetServerId !== "" && chosenCount > 0 && !overLimit && !hasInvalidPort
    && previewAnswered && !hasConflict;

  const serverOptions = useMemo<ComboboxOption[]>(
    () => (serverItems as CatalogServer[])
      .filter((server) => Boolean(server.id) && server.capabilities?.canEditProperties === true)
      .map((server) => ({
        value: server.id ?? "",
        label: server.hostname ?? "",
        description: server.ipAddress ?? "",
      })),
    [serverItems],
  );

  const handleMove = async () => {
    if (movingRef.current || !canMove) return;
    const items = JSON.parse(itemsKey) as MoveDeploymentItemRequest[];
    const targetName = serverItems.find((server) => server.id === targetServerId)?.hostname ?? serverText;
    movingRef.current = true;
    setMoving(true);
    setMoveError(null);
    try {
      const answer = await ApplicationService.moveDeployments({ targetServerId, items });
      const movedCount = answer.items.length > 0 ? answer.items.length : items.length;
      toast.success(`Moved ${movedCount} ${movedCount === 1 ? "deployment" : "deployments"} to ${targetName}.`);
      onMoved();
    } catch (error: unknown) {
      const refusedItems = conflictItemsOf(error);
      if (refusedItems) {
        setRefused(refusedItems);
        setMoveError(NOTHING_MOVED_MESSAGE);
      } else {
        setMoveError(getErrorMessage(error, MOVE_FAILED_MESSAGE));
      }
    } finally {
      movingRef.current = false;
      if (mountedRef.current) setMoving(false);
    }
  };

  const closeOnBackdrop = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || movingRef.current) return;
    onClose();
  };

  return (
    <Portal>
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2 sm:p-4" onClick={closeOnBackdrop}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="flex max-h-full w-full max-w-[52rem] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-2xl outline-none"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border p-4">
          <div className="flex items-center gap-3">
            <span className="rounded-lg bg-primary/10 p-2 text-primary-strong"><MoveRight size={20} /></span>
            <div>
              <h2 id={titleId} className="font-display text-lg font-bold text-foreground">Move to server</h2>
              <p className="text-xs text-muted-foreground">Ports are checked before anything changes.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={moving}
            aria-label="Close"
            className="text-muted-foreground transition-colors hover:text-foreground focus:outline-none disabled:opacity-50"
          >
            <X size={22} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={serverFieldId} className="text-sm font-medium text-muted-foreground">Target server</label>
            <Combobox
              id={serverFieldId}
              value={targetServerId}
              inputValue={serverText}
              onInputChange={setServerText}
              onChange={(value) => setTargetServerId(value)}
              options={serverOptions}
              disabled={moving}
              loading={serversLoading || serversFetchingMore}
              loadingMessage="Loading servers…"
              errorMessage={serversFailed ? SERVERS_FAILED_MESSAGE : undefined}
              placeholder="Search a server by hostname or IP address"
              invalid={serversFailed}
            />
            {serversFailed && (
              <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-foreground">
                <span>{getErrorMessage(serversError, SERVERS_FAILED_MESSAGE)}</span>
                <button type="button" onClick={() => void refetchServers()} className="font-semibold underline underline-offset-2">
                  Try again
                </button>
              </div>
            )}
          </div>

          {overLimit && (
            <p role="alert" className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs font-medium text-foreground">
              {chosenCount} deployments are chosen. You can move at most 200 deployments in one move.
            </p>
          )}

          <div className="min-h-0 overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-left text-sm max-sm:block sm:min-w-[40rem]">
              <thead className="bg-panel text-[10px] uppercase tracking-widest text-muted-foreground max-sm:hidden">
                <tr>
                  <th scope="col" className="px-3 py-2 font-label font-bold">Application</th>
                  <th scope="col" className="px-3 py-2 font-label font-bold">Present server</th>
                  <th scope="col" className="px-3 py-2 font-label font-bold">Present port</th>
                  <th scope="col" className="px-3 py-2 font-label font-bold">Target port</th>
                  <th scope="col" className="px-3 py-2 font-label font-bold">Status</th>
                  <th scope="col" className="px-3 py-2 font-label font-bold">Move</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50 max-sm:block">
                {entries.map((entry) => {
                  if (entry.kind === "undeployed") {
                    return (
                      <tr
                        key={`undeployed-${entry.appId}`}
                        className="max-sm:grid max-sm:grid-cols-[minmax(0,1fr)] max-sm:gap-y-1 max-sm:px-3 max-sm:py-3"
                      >
                        <td className="px-3 py-2 font-medium text-foreground max-sm:block max-sm:p-0">{entry.appName}</td>
                        <td colSpan={5} className="px-3 py-2 text-xs italic text-muted-foreground max-sm:block max-sm:p-0">Not deployed, nothing to move</td>
                      </tr>
                    );
                  }
                  const { choice } = entry;
                  const chosen = isChosen(choice);
                  const rawPort = portTextOf(choice);
                  const portValid = parsePort(rawPort);
                  const portOutOfRange = chosen && portValid === null;
                  const conflict = chosen ? conflictByMapping.get(choice.portMappingId) : undefined;
                  const sentence = conflict ? conflictSentence(conflict, portValid) : null;
                  const message = !chosen ? null : portOutOfRange ? PORT_RANGE_MESSAGE : sentence;
                  const invalid = chosen && (portOutOfRange || Boolean(conflict));
                  const messageId = `${baseId}-status-${choice.portMappingId}`;
                  return (
                    <tr
                      key={choice.portMappingId}
                      className={`${chosen ? "" : "opacity-70"} max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-start max-sm:gap-x-3 max-sm:gap-y-1.5 max-sm:px-3 max-sm:py-3`}
                    >
                      <td className="px-3 py-2 font-medium text-foreground max-sm:col-start-1 max-sm:row-start-1 max-sm:block max-sm:min-w-0 max-sm:p-0">
                        <div>{choice.applicationName}</div>
                        <div className="mt-0.5 text-xs text-muted-foreground sm:hidden">
                          <span>{choice.presentHostname}</span>
                          <span aria-hidden="true"> · </span>
                          <span className="font-mono">{choice.presentPort}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-muted-foreground max-sm:hidden">{choice.presentHostname}</td>
                      <td className="px-3 py-2 font-mono text-xs text-muted-foreground max-sm:hidden">{choice.presentPort}</td>
                      <td className="px-3 py-2 max-sm:col-start-1 max-sm:row-start-2 max-sm:block max-sm:p-0">
                        <input
                          type="number"
                          min={MIN_PORT}
                          max={MAX_PORT}
                          inputMode="numeric"
                          value={rawPort}
                          disabled={!chosen || moving}
                          onChange={(event) => {
                            const next = event.target.value;
                            setPorts((previous) => ({ ...previous, [choice.portMappingId]: next }));
                          }}
                          aria-label={`Target port for ${choice.applicationName} on ${choice.presentHostname}`}
                          aria-invalid={invalid ? "true" : undefined}
                          aria-describedby={message ? messageId : undefined}
                          className={`w-24 rounded-md border bg-background px-2 py-1 font-mono text-sm text-foreground outline-none transition-colors focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-50 ${
                            invalid ? "border-danger" : "border-border"
                          }`}
                        />
                      </td>
                      <td className="px-3 py-2 text-xs max-sm:col-span-2 max-sm:col-start-1 max-sm:row-start-3 max-sm:block max-sm:p-0">
                        {message && (
                          <p id={messageId} className={invalid ? "font-medium text-foreground" : "text-muted-foreground"}>
                            {message}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2 max-sm:col-start-2 max-sm:row-start-1 max-sm:block max-sm:justify-self-end max-sm:p-0">
                        <input
                          type="checkbox"
                          checked={chosen}
                          disabled={moving}
                          onChange={() => {
                            const next = !isChosen(choice);
                            setChoices((previous) => ({ ...previous, [choice.portMappingId]: next }));
                          }}
                          aria-label={`Move ${choice.applicationName} from ${choice.presentHostname}`}
                          className="h-4 w-4 cursor-pointer accent-primary disabled:cursor-not-allowed"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <p role="status" aria-live="polite" className="min-h-[1.25rem] text-xs text-muted-foreground">
            {preview.status === "checking" ? "Checking ports…" : ""}
          </p>

          {preview.status === "failed" && (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-foreground">
              <span>{preview.message}</span>
              <button type="button" onClick={() => setRetryToken((value) => value + 1)} className="font-semibold underline underline-offset-2">
                Try again
              </button>
            </div>
          )}

          {moveError && (
            <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm font-medium text-foreground">
              {moveError}
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-3 border-t border-border p-4">
          <button
            type="button"
            onClick={onClose}
            disabled={moving}
            className="px-4 h-9 rounded-lg border border-border text-sm font-semibold text-foreground transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleMove()}
            disabled={!canMove}
            aria-label={moving ? "Move" : undefined}
            className="flex items-center gap-2 rounded-lg bg-primary px-5 h-9 text-sm font-bold text-primary-foreground shadow-[0_0_20px_oklch(0.62_0.22_25/0.2)] transition-all hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
          >
            {moving ? "Moving…" : "Move"}
          </button>
        </div>
      </div>
    </div>
    </Portal>
  );
}
