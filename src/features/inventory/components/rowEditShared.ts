import { getErrorMessage } from "@/shared/utils/errorUtils";

/**
 * The pieces the two inventory tables share while a row is edited in place: the field and
 * button classes that keep a row readable, the choice list that keeps a stored value no option
 * offers, the fixed width of the Actions column and the sentence a refused save shows.
 */

export const CELL_FIELD = "h-7 w-full min-w-0 rounded border border-border bg-background px-2 text-foreground";
export const ROW_ACTION_BUTTON =
  "h-7 shrink-0 whitespace-nowrap rounded-md border px-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
/** Wide enough for Save, Cancel and More details, so opening a row moves no other column. */
export const ACTIONS_COLUMN = "w-[9.25rem] min-w-[9.25rem]";

/** Said when a finished reload no longer returns the row that is open with unsaved changes. */
export const SERVER_GONE_NOTICE = "This server is no longer available. Your changes were not saved.";
export const APP_GONE_NOTICE = "This application is no longer available. Your changes were not saved.";

/** The values offered for a choice, plus the row's stored value when it is not one of them. */
export function optionsWith(suggested: readonly string[], stored: string): string[] {
  return stored && !suggested.includes(stored) ? [...suggested, stored] : [...suggested];
}

/** The sentence a refused row save shows in the row: the server's own message when there is one. */
export function describeRowSaveError(error: unknown): string {
  return getErrorMessage(error, "Unable to save this row.");
}
