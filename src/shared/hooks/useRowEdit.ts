import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";

/**
 * One row of a table edited in place: the open row, its draft, whether the draft differs from
 * the row it opened with, a save in flight, Enter to save, Escape to cancel, and focus moving
 * into the row when it opens and back to its Edit button when it closes.
 *
 * A refused save keeps the row open and puts the focus back on the field it was in before the
 * save disabled the row (the first field when a button had it); Enter and Escape are ignored
 * while an input method is composing.
 *
 * The DOM ids are supplied by the caller: the row's first field is focused on open and the
 * row's Edit button gets focus back on close, so a page names both in the table it renders.
 */

export const ROW_SWITCH_NOTICE = "Save or cancel this row first";

const DEFAULT_FAILURE = "Unable to save the row.";

export interface RowSubmit<R, D> {
  /** Sends the draft; a rejection keeps the row open and its reason becomes the row's message. */
  commit: (row: R, draft: D) => Promise<void>;
  /** Turns a rejection into the sentence shown in the row. */
  describeError?: (error: unknown) => string;
}

export interface RowEditOptions<R extends { id: string }, D extends Record<string, string>> {
  /** The editable fields of a row, as the draft that is changed while the row is open. */
  toDraft: (row: R) => D;
  firstFieldId: (rowId: string) => string;
  editButtonId: (rowId: string) => string;
}

export interface RowEditor<R, D> {
  /** The row as it was when the editor opened; a reload of the list does not replace it. */
  row: R;
  draft: D;
  saving: boolean;
}

function sameDraft<D extends Record<string, string>>(a: D, b: D) {
  const keys = Object.keys(a) as (keyof D)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function focusById(id: string) {
  const element = document.getElementById(id);
  element?.focus();
}

export function useRowEdit<R extends { id: string }, D extends Record<string, string>>({
  toDraft,
  firstFieldId,
  editButtonId,
}: RowEditOptions<R, D>) {
  const [editor, setEditor] = useState<RowEditor<R, D> | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const editorRef = useRef<RowEditor<R, D> | null>(null);
  const submitRef = useRef<RowSubmit<R, D> | null>(null);
  const savingRef = useRef(false);
  const openIdRef = useRef<string | null>(null);
  const refocusRef = useRef<string | null>(null);

  // The ref is the current editor for the handlers, so two events in the same tick (Enter and
  // the Save click it triggers) read the same state instead of a stale render's closure.
  const apply = useCallback((next: RowEditor<R, D> | null) => {
    editorRef.current = next;
    setEditor(next);
  }, []);

  useEffect(() => {
    const openId = editor?.row.id ?? null;
    if (openId === openIdRef.current) return;
    const previous = openIdRef.current;
    openIdRef.current = openId;
    if (openId) focusById(firstFieldId(openId));
    else if (previous) focusById(editButtonId(previous));
  }, [editor, firstFieldId, editButtonId]);

  // A refused save puts the focus back on the field it was in before the save disabled the row.
  useEffect(() => {
    const target = refocusRef.current;
    if (!target || !editor || editor.saving) return;
    refocusRef.current = null;
    focusById(target);
  }, [editor]);

  /**
   * Opens a row. While the open row has unsaved changes the editor stays where it is and says
   * so; an untouched open row gives way to the row clicked.
   */
  const open = useCallback(
    (row: R, submit: RowSubmit<R, D>) => {
      const current = editorRef.current;
      if (savingRef.current) return;
      if (current && current.row.id !== row.id && !sameDraft(toDraft(current.row), current.draft)) {
        setMessage(ROW_SWITCH_NOTICE);
        return;
      }
      submitRef.current = submit;
      refocusRef.current = null;
      setMessage(null);
      apply({ row, draft: toDraft(row), saving: false });
    },
    [apply, toDraft],
  );

  const change = useCallback(
    (patch: Partial<D>) => {
      const current = editorRef.current;
      if (!current || current.saving) return;
      apply({ ...current, draft: { ...current.draft, ...patch } });
      setMessage(null);
    },
    [apply],
  );

  const cancel = useCallback(() => {
    if (!editorRef.current || savingRef.current) return;
    refocusRef.current = null;
    setMessage(null);
    apply(null);
  }, [apply]);

  const save = useCallback(async () => {
    const current = editorRef.current;
    const submit = submitRef.current;
    if (!current || !submit || savingRef.current) return;
    // The row's fields and buttons are disabled while the save runs, so the browser drops the
    // focus to the page; remember where it was so a refused save can hand it back.
    const focused = document.activeElement as HTMLElement | null;
    const focusedField = focused && focused.tagName !== "BUTTON" ? focused.id : "";
    const restoreId = focusedField || firstFieldId(current.row.id);
    savingRef.current = true;
    setMessage(null);
    apply({ ...current, saving: true });
    try {
      await submit.commit(current.row, current.draft);
      savingRef.current = false;
      apply(null);
    } catch (error) {
      savingRef.current = false;
      const pending = editorRef.current;
      if (pending) {
        refocusRef.current = restoreId;
        apply({ ...pending, saving: false });
      }
      setMessage(submit.describeError ? submit.describeError(error) : DEFAULT_FAILURE);
    }
  }, [apply, firstFieldId]);

  /** Enter saves and Escape cancels; a button runs its own click and a select picks on Enter. */
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      // An input method uses Enter to accept a word; that key press is not a save or a cancel.
      if (event.nativeEvent?.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        cancel();
        return;
      }
      if (event.key !== "Enter") return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "BUTTON" || tag === "SELECT" || tag === "TEXTAREA") return;
      event.preventDefault();
      void save();
    },
    [cancel, save],
  );

  const dirty = editor !== null && !sameDraft(toDraft(editor.row), editor.draft);

  return { editor, dirty, message, open, change, cancel, save, onKeyDown };
}
