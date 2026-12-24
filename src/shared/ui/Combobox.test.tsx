import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeAll } from "vitest";
import React from "react";

/**
 * A reusable searchable combobox: the text field filters the list by the option label and its
 * secondary description (a server's hostname and IP address), and the keyboard and ARIA surface
 * follow the WAI-ARIA combobox pattern.
 *
 * The component is imported at run time so this file still loads while `src/shared/ui/Combobox`
 * does not exist yet, and every test below then names the missing behaviour on its own.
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

function renderCombobox(props: Partial<ComboboxProps> = {}) {
  expect(typeof Combobox, "src/shared/ui/Combobox.tsx must export a Combobox component").toBe("function");
  const Component = Combobox as ComboboxComponent;
  const all: ComboboxProps = {
    id: "target",
    options: OPTIONS,
    value: "",
    onChange: vi.fn(),
    ...props,
  };
  return render(<Component {...all} />);
}

function rerenderCombobox(rerender: (ui: React.ReactElement) => void, props: Partial<ComboboxProps> = {}) {
  const Component = Combobox as ComboboxComponent;
  const all: ComboboxProps = {
    id: "target",
    options: OPTIONS,
    value: "",
    onChange: vi.fn(),
    ...props,
  };
  rerender(<Component {...all} />);
}

function optionTexts(): string[] {
  return screen.getAllByRole("option").map((option) => option.textContent ?? "");
}

describe("Combobox", () => {
  it("renders a collapsed ARIA combobox that opens a listbox when the user types", () => {
    renderCombobox();

    const input = screen.getByRole("combobox");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveAttribute("aria-autocomplete", "list");
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.change(input, { target: { value: "a" } });

    expect(input).toHaveAttribute("aria-expanded", "true");
    const listbox = screen.getByRole("listbox");
    expect(listbox.id).not.toBe("");
    expect(input).toHaveAttribute("aria-controls", listbox.id);
    expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
  });

  it("filters the list by label and by description, ignoring case", () => {
    renderCombobox();
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "BETA" } });
    expect(optionTexts()).toHaveLength(1);
    expect(optionTexts()[0]).toContain("beta-app-02");
    expect(optionTexts()[0]).toContain("10.20.0.2");

    fireEvent.change(input, { target: { value: "10.30.0" } });
    expect(optionTexts()).toHaveLength(1);
    expect(optionTexts()[0]).toContain("gamma-db-03");
    expect(optionTexts()[0]).toContain("10.30.0.3");
  });

  it("shows a no-match message when no option matches the typed text", () => {
    renderCombobox();
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "no-such-server" } });

    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText(/no match/i)).toBeDefined();
  });

  it("moves the active option with the arrow keys and chooses it with Enter", () => {
    const onChange = vi.fn();
    renderCombobox({ onChange });
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "0" } });
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(3);
    expect(options[0].id).not.toBe("");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", options[0].id);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", options[1].id);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input).toHaveAttribute("aria-activedescendant", options[0].id);
    fireEvent.keyDown(input, { key: "ArrowDown" });

    fireEvent.keyDown(input, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith("b");
    expect((input as HTMLInputElement).value).toBe("beta-app-02");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  it("closes the list with Escape without choosing an option", () => {
    const onChange = vi.fn();
    renderCombobox({ onChange });
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", screen.getAllByRole("option")[0].id);

    fireEvent.keyDown(input, { key: "Escape" });

    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("chooses an option on click and shows its label in the field", () => {
    const onChange = vi.fn();
    renderCombobox({ onChange });
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: "gam" } });
    fireEvent.click(screen.getByRole("option", { name: /gamma-db-03/ }));

    expect(onChange).toHaveBeenCalledWith("c");
    expect((input as HTMLInputElement).value).toBe("gamma-db-03");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("shows the label of the chosen option and clears the choice when the field is emptied", () => {
    const onChange = vi.fn();
    renderCombobox({ value: "a", onChange });
    const input = screen.getByRole("combobox");
    expect((input as HTMLInputElement).value).toBe("alpha-web-01");

    fireEvent.change(input, { target: { value: "" } });

    expect(onChange).toHaveBeenCalledWith("");
    expect((input as HTMLInputElement).value).toBe("");
  });

  it("reports the typed text and marks the field invalid when asked", () => {
    const onInputChange = vi.fn();
    const { rerender } = renderCombobox({ onInputChange });
    const input = screen.getByRole("combobox");
    expect(input).not.toHaveAttribute("aria-invalid", "true");

    fireEvent.change(input, { target: { value: "ghost-host" } });

    expect(onInputChange).toHaveBeenLastCalledWith("ghost-host");

    rerenderCombobox(rerender, { onInputChange, invalid: true });
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-invalid", "true");
  });
});
