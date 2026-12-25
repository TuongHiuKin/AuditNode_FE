import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/shared/ui/primitives/utils";

export interface ComboboxOption {
  value: string;
  /** Text shown in the field once chosen, and the main text of the row. */
  label: string;
  /** Secondary text of the row; typed text matches it as well. */
  description?: string;
}

export interface ComboboxProps {
  id?: string;
  /** The chosen option's value, or `""` when nothing is chosen. */
  value: string;
  onChange: (value: string) => void;
  options: ComboboxOption[];
  /**
   * When given, the field shows this text and the parent owns it; every change of the text is
   * reported through `onInputChange`, so typing that is not a choice can be shown again after the
   * field is mounted a second time.
   */
  inputValue?: string;
  /** Called with the text in the field whenever it changes: typed, chosen or replaced. */
  onInputChange?: (text: string) => void;
  placeholder?: string;
  invalid?: boolean;
  /** Disables the field; the list stays closed while the field cannot be used. */
  disabled?: boolean;
  loading?: boolean;
  loadingMessage?: string;
  errorMessage?: string;
  className?: string;
  inputClassName?: string;
}

const DEFAULT_INPUT_CLASS =
  "w-full bg-background border border-border text-foreground text-sm rounded-lg p-2.5 focus:ring-1 focus:ring-primary focus:border-primary outline-none transition-all";

function matches(option: ComboboxOption, needle: string): boolean {
  return (
    option.label.toLowerCase().includes(needle) ||
    (option.description ?? "").toLowerCase().includes(needle)
  );
}

/**
 * A searchable single-choice combobox (WAI-ARIA combobox pattern).
 *
 * The field shows the chosen option's label; typing opens the list and filters it by label and
 * description. Arrow keys move the active option, Enter chooses it (the only match when no option
 * is active), Escape closes the list without choosing and Tab leaves the field as usual.
 */
export function Combobox({
  id,
  value,
  onChange,
  options,
  inputValue,
  onInputChange,
  placeholder,
  invalid = false,
  disabled = false,
  loading = false,
  loadingMessage = "Loading…",
  errorMessage,
  className,
  inputClassName,
}: ComboboxProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const listboxId = `${inputId}-listbox`;
  const rootRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<(HTMLLIElement | null)[]>([]);

  const selected = options.find((option) => option.value === value);
  const textControlled = inputValue !== undefined;
  const [ownText, setOwnText] = useState(selected?.label ?? "");
  const text = textControlled ? inputValue : ownText;
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const lastValue = useRef(value);
  // The field asked the parent to drop its choice while the user keeps typing: the `value` that
  // comes back empty must not wipe the text that is being typed.
  const selfCleared = useRef(false);

  const showText = (next: string) => {
    if (!textControlled) setOwnText(next);
    onInputChange?.(next);
  };

  // A choice made outside the field (or cleared by the parent) replaces the shown text.
  useEffect(() => {
    if (lastValue.current === value) return;
    lastValue.current = value;
    if (selfCleared.current && value === "") {
      selfCleared.current = false;
      return;
    }
    selfCleared.current = false;
    const next = options.find((option) => option.value === value)?.label ?? "";
    if (textControlled) onInputChange?.(next);
    else setOwnText(next);
  }, [value, options, textControlled, onInputChange]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    optionRefs.current[activeIndex]?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeIndex]);

  const needle = text.trim().toLowerCase();
  const results = needle === "" ? options : options.filter((option) => matches(option, needle));

  const statusText = loading
    ? loadingMessage
    : errorMessage
      ? errorMessage
      : results.length === 0
        ? "No matches"
        : `${results.length} ${results.length === 1 ? "match" : "matches"} available`;

  const selectOption = (option: ComboboxOption) => {
    if (disabled) return;
    showText(option.label);
    setOpen(false);
    setActiveIndex(-1);
    selfCleared.current = false;
    onChange(option.value);
  };

  const handleTextChange = (next: string) => {
    if (disabled) return;
    showText(next);
    setOpen(true);
    setActiveIndex(-1);
    if (value && next !== selected?.label) {
      selfCleared.current = true;
      onChange("");
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      setActiveIndex((previous) => {
        if (results.length === 0) return -1;
        if (previous < 0) return 0;
        return Math.min(previous + 1, results.length - 1);
      });
      return;
    }
    if (event.key === "ArrowUp") {
      if (!open) return;
      event.preventDefault();
      setActiveIndex((previous) => {
        if (results.length === 0) return -1;
        return Math.max(previous - 1, 0);
      });
      return;
    }
    if (event.key === "Enter") {
      if (!open) return;
      if (activeIndex >= 0 && results[activeIndex]) {
        event.preventDefault();
        selectOption(results[activeIndex]);
        return;
      }
      if (results.length === 1) {
        event.preventDefault();
        selectOption(results[0]);
        return;
      }
      if (results.length > 1) event.preventDefault();
      return;
    }
    if (event.key === "Escape") {
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setActiveIndex(-1);
      return;
    }
    if (event.key === "Tab") {
      setOpen(false);
      setActiveIndex(-1);
    }
  };

  const listOpen = open && !disabled;

  return (
    <div className={cn("relative w-full", className)} ref={rootRef}>
      <input
        id={inputId}
        type="text"
        role="combobox"
        autoComplete="off"
        disabled={disabled}
        aria-expanded={listOpen}
        aria-autocomplete="list"
        aria-controls={listOpen ? listboxId : undefined}
        aria-activedescendant={
          listOpen && activeIndex >= 0 && results[activeIndex]
            ? `${listboxId}-opt-${activeIndex}`
            : undefined
        }
        aria-invalid={invalid ? "true" : undefined}
        placeholder={placeholder}
        className={cn(DEFAULT_INPUT_CLASS, "disabled:cursor-not-allowed disabled:opacity-50", inputClassName)}
        value={text}
        onChange={(event) => handleTextChange(event.target.value)}
        onClick={() => {
          if (!disabled && !open) setOpen(true);
        }}
        onKeyDown={handleKeyDown}
      />
      {listOpen && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 rounded-lg border border-border bg-surface shadow-2xl">
          {results.length > 0 && (
            <ul id={listboxId} role="listbox" className="max-h-60 overflow-y-auto py-1">
              {results.map((option, index) => (
                <li
                  key={option.value}
                  id={`${listboxId}-opt-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  ref={(node) => {
                    optionRefs.current[index] = node;
                  }}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectOption(option)}
                  className={cn(
                    "flex cursor-pointer items-baseline justify-between gap-3 px-3 py-2 text-sm text-foreground transition-colors hover:bg-surface-hover",
                    index === activeIndex && "bg-surface-hover",
                  )}
                >
                  <span className="truncate font-medium">{option.label}</span>
                  {option.description && (
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {option.description}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div
            role="status"
            aria-live="polite"
            className={cn(
              results.length > 0
                ? "sr-only"
                : "px-3 py-2 text-sm text-muted-foreground",
            )}
          >
            {statusText}
          </div>
        </div>
      )}
    </div>
  );
}
