import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { ROW_SWITCH_NOTICE, useRowEdit } from "@/shared/hooks/useRowEdit";

/**
 * The row-edit hook on its own: the state round AP reuses for other tables (open row, draft,
 * dirty flag, one save at a time, a refused switch, a failed save).
 */

type Row = { id: string; name: string; notes: string | null };
type Draft = Record<"name", string>;

const options = {
  toDraft: (row: Row): Draft => ({ name: row.name }),
  firstFieldId: (id: string) => `row-${id}-name`,
  editButtonId: (id: string) => `edit-${id}`,
};

const alpha: Row = { id: "alpha", name: "Alpha", notes: "kept" };
const beta: Row = { id: "beta", name: "Beta", notes: null };

function useEditor() {
  return useRowEdit<Row, Draft>(options);
}

describe("useRowEdit", () => {
  it("opens a row and reports the draft as clean until something changes", () => {
    const { result } = renderHook(useEditor);
    act(() => result.current.open(alpha, { commit: vi.fn() }));

    expect(result.current.editor?.row.id).toBe("alpha");
    expect(result.current.dirty).toBe(false);

    act(() => result.current.change({ name: "Alpha EU" }));
    expect(result.current.dirty).toBe(true);
  });

  it("keeps a dirty row open and says so when another row is clicked", () => {
    const { result } = renderHook(useEditor);
    act(() => result.current.open(alpha, { commit: vi.fn() }));
    act(() => result.current.change({ name: "Alpha EU" }));
    act(() => result.current.open(beta, { commit: vi.fn() }));

    expect(result.current.editor?.row.id).toBe("alpha");
    expect(result.current.editor?.draft.name).toBe("Alpha EU");
    expect(result.current.message).toBe(ROW_SWITCH_NOTICE);
  });

  it("switches to another row when the open row has no changes", () => {
    const { result } = renderHook(useEditor);
    act(() => result.current.open(alpha, { commit: vi.fn() }));
    act(() => result.current.open(beta, { commit: vi.fn() }));

    expect(result.current.editor?.row.id).toBe("beta");
    expect(result.current.message).toBeNull();
  });

  it("runs one save at a time and closes the row when it succeeds", async () => {
    let release: () => void = () => {};
    const commit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const { result } = renderHook(useEditor);
    act(() => result.current.open(alpha, { commit }));

    act(() => {
      void result.current.save();
      void result.current.save();
    });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(result.current.editor?.saving).toBe(true);

    await act(async () => {
      release();
    });
    expect(result.current.editor).toBeNull();
  });

  it("keeps the row and its draft open with the reason when the save fails", async () => {
    const commit = vi.fn().mockRejectedValue(new Error("boom"));
    const { result } = renderHook(useEditor);
    act(() => result.current.open(alpha, { commit }));
    act(() => result.current.change({ name: "Alpha EU" }));

    await act(async () => {
      await result.current.save();
    });

    expect(result.current.editor?.row.id).toBe("alpha");
    expect(result.current.editor?.draft.name).toBe("Alpha EU");
    expect(result.current.editor?.saving).toBe(false);
    expect(result.current.message).toBe("Unable to save the row.");
  });

  it("closes the row on cancel", () => {
    const { result } = renderHook(useEditor);
    act(() => result.current.open(alpha, { commit: vi.fn() }));
    act(() => result.current.change({ name: "Alpha EU" }));
    act(() => result.current.cancel());

    expect(result.current.editor).toBeNull();
    expect(result.current.dirty).toBe(false);
  });

  it("ignores Enter and Escape while an input method is composing", () => {
    const commit = vi.fn();
    const { result } = renderHook(useEditor);
    act(() => result.current.open(alpha, { commit }));
    act(() => result.current.change({ name: "Alpha EU" }));

    for (const key of ["Enter", "Escape"]) {
      const preventDefault = vi.fn();
      const composing = {
        key,
        nativeEvent: { isComposing: true },
        target: document.body,
        preventDefault,
      } as unknown as ReactKeyboardEvent<HTMLElement>;
      act(() => result.current.onKeyDown(composing));
      expect(preventDefault, `${key} was handled while the input method was composing`).not.toHaveBeenCalled();
    }

    expect(commit, "a composing key press saved the row").not.toHaveBeenCalled();
    expect(result.current.editor?.row.id).toBe("alpha");
    expect(result.current.editor?.draft.name).toBe("Alpha EU");
  });
});
