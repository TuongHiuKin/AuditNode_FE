import { useLayoutEffect, useState, type FormEvent } from "react";
import { ScrollText, Search } from "lucide-react";
import { useHeader } from "@/app/hooks/useHeader";
import { useAuditLog } from "@/features/admin-users/api/useAuditLog";
import type { AuditLogEntry } from "@/features/admin-users/api/auditLog";
import {
  AUDIT_ACTIONS,
  NO_DETAILS,
  auditActionWords,
  auditDetailsSentence,
} from "@/features/admin-users/auditLogText";

const PAGE_SIZE = 25;

/** Local time of the browser, with the date and the seconds. */
function formatLocalTime(value: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return value;
  return at.toLocaleString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function name(value: string | null): string {
  return value && value !== "" ? value : NO_DETAILS;
}

export function AdminAuditLog() {
  const [input, setInput] = useState("");
  const [user, setUser] = useState("");
  const [action, setAction] = useState("");
  const [page, setPage] = useState(0);
  const { setHeader } = useHeader();
  const { data, isPending, isError } = useAuditLog({
    first: page * PAGE_SIZE,
    max: PAGE_SIZE,
    action,
    user,
  });
  const rows: AuditLogEntry[] = data ?? [];

  // The breadcrumb is part of the page's first paint, so it is set before the browser paints.
  useLayoutEffect(() => {
    setHeader(
      ["ADMINISTRATION", "AUDIT LOG"],
      "Audit log",
      "Who changed what in the administration of AuditNode.",
      <ScrollText size={20} />,
    );
  }, [setHeader]);

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    setPage(0);
    setUser(input.trim());
  };

  const changeAction = (value: string) => {
    setPage(0);
    setAction(value);
  };

  const filterActive = user !== "" || action !== "";
  // "No changes recorded yet." belongs to page 1 without a filter; a later page that is empty only
  // means the log has no rows past the previous one.
  const emptyMessage =
    page > 0 ? "No more entries." : filterActive ? "No entries match." : "No changes recorded yet.";

  return (
    <div className="flex h-full min-w-0 flex-col gap-5 overflow-auto bg-background p-4 md:p-8">
      <h1 className="sr-only">Audit log</h1>

      <div className="flex w-full min-w-0 shrink-0 flex-wrap items-end gap-3">
        <form className="flex w-full min-w-0 items-center gap-2 sm:w-[20rem] sm:shrink-0" onSubmit={submitSearch}>
          <label className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
            <span className="sr-only">Search by username</span>
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              className="h-9 w-full min-w-0 rounded-lg border border-border bg-surface pl-9 pr-3 text-sm text-foreground"
              placeholder="Username"
            />
          </label>
          <button
            type="submit"
            className="h-9 shrink-0 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground"
          >
            Search
          </button>
        </form>

        <label className="flex w-full min-w-0 flex-col gap-1 sm:w-[13rem] sm:shrink-0">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Action</span>
          <select
            value={action}
            onChange={(event) => changeAction(event.target.value)}
            className="h-9 w-full min-w-0 rounded-lg border border-border bg-surface px-3 text-sm text-foreground"
          >
            <option value="">All actions</option>
            {AUDIT_ACTIONS.map((item) => (
              <option key={item.action} value={item.action}>
                {item.words}
              </option>
            ))}
          </select>
        </label>
      </div>

      {isPending ? (
        <p role="status">Loading audit log...</p>
      ) : isError ? (
        <p className="text-danger">Unable to load the audit log.</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{emptyMessage}</p>
      ) : (
        <div tabIndex={0} className="w-full min-w-0 shrink-0 overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[44rem] table-fixed border-collapse text-left text-sm">
            <thead className="bg-panel text-xs uppercase text-muted-foreground">
              <tr>
                <th scope="col" className="w-[11rem] p-3">Time</th>
                <th scope="col" className="w-[9rem] p-3">Administrator</th>
                <th scope="col" className="w-[10rem] p-3">Action</th>
                <th scope="col" className="w-[9rem] p-3">User</th>
                <th scope="col" className="p-3">Details</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((entry) => (
                <tr key={entry.id} className="border-t border-border">
                  <td className="whitespace-nowrap p-3 text-muted-foreground">{formatLocalTime(entry.at)}</td>
                  <td className="truncate p-3">{name(entry.actorUsername)}</td>
                  <td className="truncate p-3">{auditActionWords(entry.action)}</td>
                  <td className="truncate p-3">{name(entry.targetUsername)}</td>
                  <td className="p-3">{auditDetailsSentence(entry.action, entry.details)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex shrink-0 justify-end gap-2">
        <button
          type="button"
          disabled={page === 0}
          onClick={() => setPage((value) => value - 1)}
          className="rounded border border-border px-3 py-1 disabled:opacity-40"
        >
          Previous
        </button>
        <span className="px-2 py-1 text-sm">Page {page + 1}</span>
        <button
          type="button"
          disabled={rows.length < PAGE_SIZE}
          onClick={() => setPage((value) => value + 1)}
          className="rounded border border-border px-3 py-1 disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </div>
  );
}
