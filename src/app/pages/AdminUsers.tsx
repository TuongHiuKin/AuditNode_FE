import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import axios from "axios";
import { Plus, Search, Users, X } from "lucide-react";
import { toast } from "sonner";
import { useHeader } from "@/app/hooks/useHeader";
import { useAdminUsers } from "@/features/admin-users/api/useAdminUsers";
import type { AdminUser } from "@/features/admin-users/api/adminUsers";
import apiClient from "@/shared/api/client";
import { getAccessToken, setAuthenticatedSession, type CurrentUser } from "@/shared/auth/authStore";
import { useAuth } from "@/shared/auth/AuthContext";
import { ROW_SWITCH_NOTICE, useRowEdit } from "@/shared/hooks/useRowEdit";
import { FieldLabel } from "@/shared/ui/FieldLabel";

/** The role choice of the create form; the word the user reads is User or Admin. */
type RoleChoice = "user" | "admin";

interface CreateDraft {
  username: string;
  email: string;
  password: string;
  role: RoleChoice;
}

type UserDraft = Record<"username" | "email", string>;

const EMPTY_DRAFT: CreateDraft = { username: "", email: "", password: "", role: "user" };

const OWN_ACCOUNT_REASON = "You cannot do this to your own account.";
const OWN_REASON_ID = "own-account-reason";

/**
 * The sentence each refusal `code` is shown as, whatever HTTP status carried it; a failure
 * without one of these codes (a network error included) gets the general text.
 */
const REFUSAL_TEXT: Record<string, string> = {
  self_action: OWN_ACCOUNT_REASON,
  last_admin: "The last SystemAdmin cannot be locked, demoted or deleted.",
  owns_catalog:
    "This user still owns catalog data. Delete or transfer it first, or lock the account instead.",
  identity_exists: "The username or email already exists.",
  protected: "The emergency SystemAdmin cannot be modified through AuditNode.",
};

const GENERAL_REFUSAL = "Unable to update the user.";

function describeRefusal(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const code = (error.response?.data as { code?: unknown } | undefined)?.code;
    if (typeof code === "string" && code in REFUSAL_TEXT) return REFUSAL_TEXT[code];
  }
  return GENERAL_REFUSAL;
}

function toUserDraft(user: AdminUser): UserDraft {
  return { username: user.username, email: user.email ?? "" };
}

/** The words shown in the sidebar after the signed-in administrator renames the own account. */
async function refreshOwnIdentity(): Promise<void> {
  const token = getAccessToken();
  if (!token) return;
  try {
    const response = await apiClient.get<CurrentUser>("/api/v1/auth/me");
    setAuthenticatedSession(token, response.data);
  } catch {
    // The sidebar keeps the name it shows; the next session restore reads the stored one again.
  }
}

const CELL_FIELD = "h-7 w-full min-w-0 rounded border border-border bg-background px-2";
const DIALOG_FIELD =
  "w-full rounded-lg border border-border bg-background p-2.5 text-sm text-foreground outline-none transition-all focus:border-primary focus:ring-1 focus:ring-primary";
/** The username links to the page of that user and shows as a link on hover and on focus. */
const USER_LINK =
  "block truncate rounded-sm text-foreground hover:underline focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";

/**
 * Every action button has a fixed width and the block around them a fixed width, so the buttons
 * form straight columns over all rows and an edited row keeps the others where they were.
 */
const ACTION_BLOCK = "mx-auto flex w-[24rem] flex-col gap-1";
const ACTION_ROW = "flex items-center gap-2";
const ACTION_BUTTON =
  "h-7 shrink-0 whitespace-nowrap rounded-md border px-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const WIDTH_EDIT = "w-[4.25rem]";
const WIDTH_STATUS = "w-[5.5rem]";
const WIDTH_ROLE = "w-[8.25rem]";
const WIDTH_DELETE = "w-[4.5rem]";

interface RowEditorProps {
  user: AdminUser;
  draft: UserDraft;
  saving: boolean;
  message: string | null;
  onChange: (patch: Partial<UserDraft>) => void;
  onCancel: () => void;
  onSave: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
}

/** A user row turned into username and email fields in place, with Save and Cancel in the row. */
function UserRowEditor({ user, draft, saving, message, onChange, onCancel, onSave, onKeyDown }: RowEditorProps) {
  const fieldId = (field: string) => `row-${user.id}-${field}`;
  return (
    <tr className="border-t border-border bg-panel/40" onKeyDown={onKeyDown}>
      <td className="p-3">
        <label htmlFor={fieldId("username")} className="sr-only">Username of {user.username}</label>
        <input
          id={fieldId("username")}
          value={draft.username}
          disabled={saving}
          onChange={(event) => onChange({ username: event.target.value })}
          className={CELL_FIELD}
        />
      </td>
      <td className="p-3">
        <label htmlFor={fieldId("email")} className="sr-only">Email of {user.username}</label>
        <input
          id={fieldId("email")}
          type="email"
          value={draft.email}
          disabled={saving}
          onChange={(event) => onChange({ email: event.target.value })}
          className={CELL_FIELD}
        />
      </td>
      <td className="whitespace-nowrap p-3 text-muted-foreground">{user.enabled ? "Active" : "Locked"}</td>
      <td className="p-3">
        <div className={ACTION_BLOCK}>
          <div className={ACTION_ROW}>
            <button
              type="button"
              disabled={saving}
              onClick={onSave}
              className={`${ACTION_BUTTON} ${WIDTH_EDIT} border-primary bg-primary text-primary-foreground`}
            >
              Save
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={onCancel}
              className={`${ACTION_BUTTON} ${WIDTH_STATUS} border-border`}
            >
              Cancel
            </button>
          </div>
          {message && <p role="alert" className="text-xs text-destructive">{message}</p>}
        </div>
      </td>
    </tr>
  );
}

interface CreateUserDialogProps {
  draft: CreateDraft;
  error: string | null;
  submitting: boolean;
  usernameRef: RefObject<HTMLInputElement | null>;
  onChange: (next: CreateDraft) => void;
  onClose: () => void;
  onSubmit: (event: FormEvent) => void;
}

/** The Create user form in a dialog, with the same box, colours and footer as the Register dialog. */
function CreateUserDialog({ draft, error, submitting, usernameRef, onChange, onClose, onSubmit }: CreateUserDialogProps) {
  // Escape closes the dialog wherever the focus sits, including after a submit moved it to the page.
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
        aria-labelledby="create-user-title"
        className="flex max-h-full w-full max-w-[32rem] flex-col rounded-xl border border-border bg-surface shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border p-5">
          <h2 id="create-user-title" className="font-display text-xl font-bold text-foreground">Create user</h2>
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
              <FieldLabel htmlFor="new-user-username" name="Username" />
              <input
                ref={usernameRef}
                id="new-user-username"
                required
                autoComplete="off"
                disabled={submitting}
                value={draft.username}
                onChange={(event) => onChange({ ...draft, username: event.target.value })}
                className={DIALOG_FIELD}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="new-user-email" name="Email" />
              <input
                id="new-user-email"
                required
                type="email"
                autoComplete="off"
                disabled={submitting}
                value={draft.email}
                onChange={(event) => onChange({ ...draft, email: event.target.value })}
                className={DIALOG_FIELD}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="new-user-password" name="Password" />
              <input
                id="new-user-password"
                required
                minLength={8}
                type="password"
                autoComplete="new-password"
                disabled={submitting}
                value={draft.password}
                onChange={(event) => onChange({ ...draft, password: event.target.value })}
                className={DIALOG_FIELD}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="new-user-role" name="Role" />
              <select
                id="new-user-role"
                disabled={submitting}
                value={draft.role}
                onChange={(event) => onChange({ ...draft, role: event.target.value as RoleChoice })}
                className={DIALOG_FIELD}
              >
                <option value="user">User</option>
                <option value="admin">Admin</option>
              </select>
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
              Create user
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

export function AdminUsers() {
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [draft, setDraft] = useState<CreateDraft>(EMPTY_DRAFT);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const usernameInputRef = useRef<HTMLInputElement>(null);
  const hadCreateOpen = useRef(false);
  const { users, status, create, role, remove, size, update } = useAdminUsers(search, page);
  const { user: signedIn } = useAuth();
  const selfId = signedIn?.id ?? null;
  const { setHeader } = useHeader();

  const firstFieldId = useCallback((id: string) => `row-${id}-username`, []);
  const editButtonId = useCallback((id: string) => `edit-${id}`, []);
  const { editor, dirty, message, open, change, cancel, save, onKeyDown } = useRowEdit<AdminUser, UserDraft>({
    toDraft: toUserDraft,
    firstFieldId,
    editButtonId,
  });

  useEffect(() => {
    setHeader(
      ["ADMINISTRATION", "USERS"],
      "User management",
      "Manage identities and system administrators.",
      <Users size={20} />,
    );
  }, [setHeader]);

  // The focus moves to Username when the dialog opens and back to its button when it closes.
  useEffect(() => {
    if (createOpen) usernameInputRef.current?.focus();
    else if (hadCreateOpen.current) createButtonRef.current?.focus();
    hadCreateOpen.current = createOpen;
  }, [createOpen]);

  const submitRow = useCallback(
    async (user: AdminUser, rowDraft: UserDraft) => {
      await update.mutateAsync({
        id: user.id,
        input: { username: rowDraft.username.trim(), email: rowDraft.email.trim() },
      });
      if (user.id === selfId) await refreshOwnIdentity();
      toast.success("User updated.");
    },
    [selfId, update],
  );

  const startRowEdit = (user: AdminUser) => {
    setNotice(null);
    open(user, { commit: submitRow, describeError: describeRefusal });
  };

  /** A typed character clears the notice this page raised for a list action. */
  const changeDraft = (patch: Partial<UserDraft>) => {
    setNotice(null);
    change(patch);
  };

  /** A list action that would drop what the open row holds waits for the row to be saved or cancelled. */
  const blockedByOpenRow = () => {
    if (!dirty) {
      setNotice(null);
      return false;
    }
    setNotice(ROW_SWITCH_NOTICE);
    return true;
  };

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    if (blockedByOpenRow()) return;
    setPage(0);
    setSearch(input.trim());
  };

  const openCreate = () => {
    if (blockedByOpenRow()) return;
    setCreateError(null);
    setDraft(EMPTY_DRAFT);
    setCreateOpen(true);
  };

  /** Closing empties the form, the password included; it waits while the create is running. */
  const closeCreate = useCallback(() => {
    if (creating) return;
    setCreateOpen(false);
    setDraft(EMPTY_DRAFT);
    setCreateError(null);
  }, [creating]);

  const changePage = (delta: number) => {
    if (blockedByOpenRow()) return;
    setPage((value) => value + delta);
  };

  const toggleStatus = async (user: AdminUser) => {
    const enabled = !user.enabled;
    try {
      await status.mutateAsync({ id: user.id, enabled });
      toast.success(enabled ? "User unlocked." : "User locked.");
    } catch (error: unknown) {
      toast.error(describeRefusal(error));
    }
  };

  const changeRole = async (user: AdminUser) => {
    const systemAdmin = !user.isSystemAdmin;
    if (!window.confirm(`${systemAdmin ? "Grant" : "Revoke"} SystemAdmin for ${user.username}?`)) return;
    try {
      await role.mutateAsync({ id: user.id, systemAdmin });
      toast.success("System role updated.");
    } catch (error: unknown) {
      toast.error(describeRefusal(error));
    }
  };

  const deleteUser = async (user: AdminUser) => {
    if (!window.confirm(`Permanently delete ${user.username}? This cannot be undone.`)) return;
    try {
      await remove.mutateAsync(user.id);
      toast.success("User deleted.");
    } catch (error: unknown) {
      toast.error(describeRefusal(error));
    }
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      await create.mutateAsync({
        username: draft.username,
        email: draft.email,
        password: draft.password,
        systemAdmin: draft.role === "admin",
      });
      setCreateOpen(false);
      setDraft(EMPTY_DRAFT);
      toast.success("User created.");
    } catch (error: unknown) {
      setCreateError(describeRefusal(error));
    } finally {
      setCreating(false);
    }
  };

  const rows = users.data ?? [];
  const editingId = editor?.row.id ?? null;
  const rowMessage = message ?? notice;

  return (
    <div className="flex h-full min-w-0 flex-col gap-5 overflow-auto bg-background p-8">
      <h1 className="sr-only">User management</h1>

      <div className="flex w-full min-w-0 shrink-0 flex-wrap items-center justify-between gap-3">
        <form className="flex w-full min-w-0 items-center gap-2 sm:w-[20rem] sm:shrink-0" onSubmit={submitSearch}>
          <label className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
            <span className="sr-only">Search users</span>
            <input aria-label="Search users" value={input} onChange={(event) => setInput(event.target.value)} className="h-9 w-full min-w-0 rounded-lg border border-border bg-surface pl-9 pr-3 text-sm" placeholder="Username or email" />
          </label>
          <button className="h-9 shrink-0 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground">Search</button>
        </form>

        <button
          type="button"
          ref={createButtonRef}
          onClick={openCreate}
          className="flex h-9 shrink-0 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground shadow-[0_0_24px_oklch(0.62_0.22_25/0.35)] transition-all hover:bg-primary/90 hover:shadow-[0_0_32px_oklch(0.62_0.22_25/0.5)]"
        >
          <Plus size={16} />
          Create user
        </button>
      </div>

      {createOpen && (
        <CreateUserDialog
          draft={draft}
          error={createError}
          submitting={creating}
          usernameRef={usernameInputRef}
          onChange={(next) => {
            setCreateError(null);
            setDraft(next);
          }}
          onClose={closeCreate}
          onSubmit={(event) => void submitCreate(event)}
        />
      )}

      {users.isPending ? (
        <p role="status">Loading users...</p>
      ) : users.isError ? (
        <p className="text-danger">Unable to load users.</p>
      ) : (
        <div className="w-full min-w-0 shrink-0 overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[52rem] table-fixed border-collapse text-left text-sm">
            <thead className="bg-panel text-xs uppercase text-muted-foreground">
              <tr>
                <th className="p-3">User</th>
                <th className="p-3">Email</th>
                <th className="w-[7rem] p-3">Status</th>
                <th className="w-[25.5rem] p-3 text-center">Actions</th>
              </tr>
            </thead>
            <tbody>
              {/* An open row stays on screen even when the loaded list no longer holds it. */}
              {editor && editingId !== null && !rows.some((user) => user.id === editingId) && (
                <UserRowEditor
                  key={editingId}
                  user={editor.row}
                  draft={editor.draft}
                  saving={editor.saving}
                  message={rowMessage}
                  onChange={changeDraft}
                  onCancel={cancel}
                  onSave={() => void save()}
                  onKeyDown={onKeyDown}
                />
              )}
              {rows.map((user) => {
                if (editingId === user.id && editor) {
                  return (
                    <UserRowEditor
                      key={user.id}
                      user={editor.row}
                      draft={editor.draft}
                      saving={editor.saving}
                      message={rowMessage}
                      onChange={changeDraft}
                      onCancel={cancel}
                      onSave={() => void save()}
                      onKeyDown={onKeyDown}
                    />
                  );
                }
                const isOwn = user.id === selfId;
                const ownDescription = isOwn ? OWN_REASON_ID : undefined;
                return (
                  <tr key={user.id} className="border-t border-border">
                    <td className="p-3 font-semibold">
                      <Link to={`/admin/users/${encodeURIComponent(user.id)}`} className={USER_LINK} title={user.username}>
                        {user.username}
                      </Link>
                      {isOwn && (
                        <p id={OWN_REASON_ID} className="mt-0.5 text-xs font-normal text-muted-foreground">
                          {OWN_ACCOUNT_REASON}
                        </p>
                      )}
                    </td>
                    <td className="truncate p-3">{user.email || "—"}</td>
                    <td className="p-3">{user.enabled ? "Active" : "Locked"}</td>
                    <td className="p-3">
                      <div className={ACTION_BLOCK}>
                        <div className={ACTION_ROW}>
                          <button
                            type="button"
                            id={editButtonId(user.id)}
                            onClick={() => startRowEdit(user)}
                            className={`${ACTION_BUTTON} ${WIDTH_EDIT} border-border`}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={isOwn || status.isPending}
                            aria-describedby={ownDescription}
                            onClick={() => void toggleStatus(user)}
                            className={`${ACTION_BUTTON} ${WIDTH_STATUS} border-border`}
                          >
                            {user.enabled ? "Lock" : "Unlock"}
                          </button>
                          <button
                            type="button"
                            disabled={isOwn || role.isPending}
                            aria-describedby={ownDescription}
                            onClick={() => void changeRole(user)}
                            className={`${ACTION_BUTTON} ${WIDTH_ROLE} border-border`}
                          >
                            {user.isSystemAdmin ? "Remove admin" : "Make admin"}
                          </button>
                          <button
                            type="button"
                            disabled={isOwn || remove.isPending}
                            aria-describedby={ownDescription}
                            onClick={() => void deleteUser(user)}
                            className={`${ACTION_BUTTON} ${WIDTH_DELETE} border-destructive/50 text-destructive`}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex shrink-0 justify-end gap-2">
        <button disabled={page === 0} onClick={() => changePage(-1)} className="rounded border border-border px-3 py-1 disabled:opacity-40">Previous</button>
        <span className="px-2 py-1 text-sm">Page {page + 1}</span>
        <button disabled={rows.length < size} onClick={() => changePage(1)} className="rounded border border-border px-3 py-1 disabled:opacity-40">Next</button>
      </div>
    </div>
  );
}
