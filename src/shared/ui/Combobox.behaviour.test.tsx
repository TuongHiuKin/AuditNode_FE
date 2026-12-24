import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import React from "react";

/**
 * The combobox behaviour the RED review asked for on top of `Combobox.test.tsx`: Enter without an
 * active option, Escape and Tab, the announced match count, scrolling the active option into view
 * and the loading / failed messages of the list.
 */

type ComboboxOption = { value: string; label: string; description?: string };
type ComboboxProps = {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: ComboboxOption[];
  onInputChange?: (text: string) => void;
  placeholder?: string;
  invalid?: boolean;
  loading?: boolean;
  errorMessage?: string;
};
type ComboboxComponent = React.ComponentType<ComboboxProps>;

const COMBOBOX_MODULE = "@/shared/ui/Combobox";
let Combobox: ComboboxComponent | undefined;

beforeAll(async () => {
  try {
    const mod = (await import(/* @vite-ignore */ COMBOBOX_MODULE)) as { Combobox?: ComboboxComponent };
    Combobox = mod.Combobox;
  } catch {
    Combobox = undefined;
  }
});

const OPTIONS: ComboboxOption[] = [
  { value: "a", label: "alpha-web-01", description: "10.10.0.1" },
  { value: "b", label: "beta-app-02", description: "10.20.0.2" },
  { value: "c", label: "gamma-db-03", description: "10.30.0.3" },
];

const MANY: ComboboxOption[] = Array.from({ length: 30 }, (_, index) => {
  const n = String(index + 1).padStart(2, "0");
  return { value: `srv-${n}`, label: `web-node-${n}`, description: `10.90.0.${index + 1}` };
});

function renderCombobox(props: Partial<ComboboxProps> = {}) {
  expect(typeof Combobox, "src/shared/ui/Combobox.tsx must export a Combobox component").toBe("function");
  const Component = Combobox as ComboboxComponent;
  return render(
    <Component id="target" options={OPTIONS} value="" onChange={vi.fn()} {...props} />,
  );
}

function rerenderCombobox(rerender: (ui: React.ReactElement) => void, props: Partial<ComboboxProps> = {}) {
  const Component = Combobox as ComboboxComponent;
  rerender(<Component id="target" options={OPTIONS} value="" onChange={vi.fn()} {...props} />);
}

describe("Combobox behaviour", () => {
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

  afterEach(() => {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  });

  it("chooses nothing on Enter when several options match and none is active", () => {
    const onChange = vi.fn();
    renderCombobox({ onChange });
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "0" } });
    expect(screen.getAllByRole("option")).toHaveLength(3);

    fireEvent.keyDown(input, { key: "Enter" });

    expect(onChange).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe("0");
    expect(screen.getByRole("listbox")).toBeDefined();
  });

  it("chooses the only match on Enter without an active option", () => {
    const onChange = vi.fn();
    renderCombobox({ onChange });
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "gam" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith("c");
    expect((input as HTMLInputElement).value).toBe("gamma-db-03");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("keeps the typed text when Escape closes the list", () => {
    const onChange = vi.fn();
    renderCombobox({ onChange });
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "10.30" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(screen.queryByRole("listbox")).toBeNull();
    expect((input as HTMLInputElement).value).toBe("10.30");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("closes the list when Tab leaves the field", () => {
    renderCombobox();
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "a" } });
    expect(screen.getByRole("listbox")).toBeDefined();

    fireEvent.keyDown(input, { key: "Tab" });

    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("announces the number of matches to a screen reader", () => {
    renderCombobox();
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "0" } });
    expect(screen.getByRole("status").textContent).toBe("3 matches available");

    fireEvent.change(input, { target: { value: "beta" } });
    expect(screen.getByRole("status").textContent).toBe("1 match available");
  });

  it("scrolls the active option into view with many options", () => {
    const scrolled: HTMLElement[] = [];
    HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) {
      scrolled.push(this);
    };
    renderCombobox({ options: MANY });
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "10.90." } });
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(30);
    expect(scrolled).toHaveLength(0);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", options[0].id);
    expect(scrolled[scrolled.length - 1]).toBe(options[0]);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(scrolled[scrolled.length - 1]).toBe(options[1]);
  });

  it("says that the servers are loading and that the load failed instead of no match", () => {
    const { rerender } = renderCombobox({ options: [], loading: true });
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "web" } });
    expect(screen.getByRole("status").textContent).toMatch(/loading/i);
    expect(screen.queryByText(/no match/i)).toBeNull();
    expect(screen.queryAllByRole("option")).toHaveLength(0);

    rerenderCombobox(rerender, { options: [], errorMessage: "Could not load servers." });
    expect(screen.getByRole("status").textContent).toMatch(/could not load/i);
    expect(screen.queryByText(/no match/i)).toBeNull();
  });
});
