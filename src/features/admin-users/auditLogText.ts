/**
 * The words of the audit log: one list of the actions this version knows, and the details sentence
 * of each entry. The table and the Action filter both read the words from here, and later pages
 * reuse the sentences, so nothing is spelled twice.
 */

export type AuditDetails = Record<string, string> | null | undefined;

/** Every action the backend records, in the order the filter lists them. */
export const AUDIT_ACTIONS = [
  { action: "user_created", words: "Created user" },
  { action: "user_updated", words: "Updated user" },
  { action: "user_locked", words: "Locked user" },
  { action: "user_unlocked", words: "Unlocked user" },
  { action: "admin_granted", words: "Granted admin" },
  { action: "admin_revoked", words: "Removed admin" },
  { action: "user_deleted", words: "Deleted user" },
  { action: "grant_created", words: "Granted access" },
  { action: "grant_updated", words: "Changed access" },
  { action: "grant_revoked", words: "Revoked access" },
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number]["action"];

/** What a cell shows when the entry has nothing to say: the house style for an empty cell. */
export const NO_DETAILS = "—";

const ACTION_WORDS = new Map<string, string>(AUDIT_ACTIONS.map((item) => [item.action, item.words]));

/** The words for an action; an action this version does not know keeps its code. */
export function auditActionWords(action: string): string {
  return ACTION_WORDS.get(action) ?? action;
}

function text(details: AuditDetails, key: string): string | null {
  const value = details?.[key];
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * One short sentence for the details of an entry. A key that is missing or unknown to this
 * version leaves its part out, or shows the dash; the sentence never reads "undefined".
 */
export function auditDetailsSentence(action: string, details: AuditDetails): string {
  switch (action) {
    case "user_created": {
      const role = text(details, "role");
      if (role === "admin") return "Created as admin";
      if (role === "user") return "Created as user";
      return NO_DETAILS;
    }
    case "user_updated": {
      const from = text(details, "usernameFrom");
      const to = text(details, "usernameTo");
      const renamed = from !== null && to !== null ? `Renamed from ${from} to ${to}` : null;
      const emailChanged = text(details, "emailChanged") === "true";
      if (renamed && emailChanged) return `${renamed} and email changed`;
      if (renamed) return renamed;
      if (emailChanged) return "Email changed";
      return NO_DETAILS;
    }
    case "grant_created":
    case "grant_updated":
    case "grant_revoked": {
      const permission = text(details, "permission");
      const label = text(details, "label");
      const grantee = text(details, "grantee");
      const parts: string[] = [];
      if (permission !== null) parts.push(capitalize(permission));
      if (label !== null) parts.push(`on ${label}`);
      if (grantee !== null) parts.push(`for ${grantee}`);
      return parts.length > 0 ? parts.join(" ") : NO_DETAILS;
    }
    default:
      return NO_DETAILS;
  }
}
