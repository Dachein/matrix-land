import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useViewportPopover } from "./useViewportPopover";

export type WorkspaceListboxOption<TValue extends string = string> = {
  description?: ReactNode;
  disabled?: boolean;
  label: ReactNode;
  meta?: ReactNode;
  searchText?: string;
  value: TValue;
};

export type WorkspaceListboxVariant = "select" | "filter";

export function WorkspaceListbox<TValue extends string>({
  ariaLabel,
  autoFocus = false,
  className = "",
  disabled = false,
  iconBefore,
  noResultsLabel = "No matching options",
  onChange,
  options,
  popoverAlign = "start",
  popoverClassName = "",
  placeholder = "Select",
  popoverMinWidth = 180,
  searchable = false,
  searchPlaceholder = "Search",
  searchThreshold = 8,
  variant = "select",
  value
}: {
  ariaLabel: string;
  autoFocus?: boolean;
  className?: string;
  disabled?: boolean;
  iconBefore?: ReactNode;
  noResultsLabel?: ReactNode;
  onChange: (value: TValue) => void;
  options: Array<WorkspaceListboxOption<TValue>>;
  popoverAlign?: "start" | "end";
  popoverClassName?: string;
  placeholder?: ReactNode;
  popoverMinWidth?: number;
  searchable?: boolean | "auto";
  searchPlaceholder?: string;
  searchThreshold?: number;
  variant?: WorkspaceListboxVariant;
  value: TValue;
}) {
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const popoverStyle = useViewportPopover(open, buttonRef, popoverRef, { align: popoverAlign, width: popoverMinWidth });
  const selectedOption = options.find((option) => option.value === value);
  const isSearchable = searchable === true || (searchable === "auto" && options.length >= searchThreshold);
  const normalizedQuery = query.trim().toLowerCase();
  const visibleOptions = useMemo(() => {
    if (!isSearchable || !normalizedQuery) {
      return options;
    }

    return options.filter((option) => optionMatchesQuery(option, normalizedQuery));
  }, [isSearchable, normalizedQuery, options]);
  const enabledOptions = useMemo(() => visibleOptions.filter((option) => !option.disabled), [visibleOptions]);

  useEffect(() => {
    function handleDocumentPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
        setOpen(false);
      }
    }

    document.addEventListener("pointerdown", handleDocumentPointerDown);

    return () => document.removeEventListener("pointerdown", handleDocumentPointerDown);
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }

    if (isSearchable) {
      const frame = window.requestAnimationFrame(() => searchInputRef.current?.focus());
      return () => window.cancelAnimationFrame(frame);
    }
  }, [isSearchable, open]);

  function toggleListbox() {
    if (open) {
      setOpen(false);
      return;
    }

    setOpen(true);
  }

  function selectOption(option: WorkspaceListboxOption<TValue>) {
    if (option.disabled) {
      return;
    }

    onChange(option.value);
    setQuery("");
    setOpen(false);
  }

  function moveSelection(event: KeyboardEvent, direction: "first" | "last" | "next" | "previous") {
    if (enabledOptions.length === 0) {
      return;
    }

    event.preventDefault();
    const selectedIndex = enabledOptions.findIndex((option) => option.value === value);
    const nextIndex = nextOptionIndex(selectedIndex, enabledOptions.length, direction);

    onChange(enabledOptions[nextIndex].value);
    setOpen(true);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement | HTMLDivElement>) {
    if (disabled) {
      return;
    }

    if (event.key === "Escape") {
      setOpen(false);
      buttonRef.current?.focus();
      return;
    }

    if (event.currentTarget === buttonRef.current && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      toggleListbox();
      return;
    }

    if (event.key === "ArrowDown") {
      moveSelection(event, "next");
      return;
    }

    if (event.key === "ArrowUp") {
      moveSelection(event, "previous");
      return;
    }

    if (event.key === "Home") {
      moveSelection(event, "first");
      return;
    }

    if (event.key === "End") {
      moveSelection(event, "last");
    }
  }

  const popover = open ? (
    <div
      aria-label={ariaLabel}
      className={["workspaceListboxPopover", popoverClassName].filter(Boolean).join(" ")}
      id={`${id}-listbox`}
      onKeyDown={handleKeyDown}
      ref={popoverRef}
      role="listbox"
      style={{ ...popoverStyle, position: "fixed", zIndex: "var(--fw-z-dropdown)" }}
      tabIndex={-1}
    >
      {isSearchable && (
        <div className="workspaceListboxSearch">
          <input
            aria-label={searchPlaceholder}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={searchPlaceholder}
            ref={searchInputRef}
            value={query}
          />
        </div>
      )}
      {visibleOptions.length > 0 ? (
        visibleOptions.map((option) => (
          <button
            aria-selected={option.value === value}
            className={option.value === value ? "workspaceListboxOption selected" : "workspaceListboxOption"}
            disabled={option.disabled}
            key={option.value}
            onClick={() => selectOption(option)}
            role="option"
            type="button"
          >
            <span className="workspaceListboxCheck">{option.value === value ? <Check size={15} /> : null}</span>
            <span className="workspaceListboxOptionText">
              <strong>{option.label}</strong>
              {option.description && <small>{option.description}</small>}
            </span>
            {option.meta !== undefined && option.meta !== null && (
              <span className="workspaceListboxMeta">{option.meta}</span>
            )}
          </button>
        ))
      ) : (
        <div className="workspaceListboxEmpty">{noResultsLabel}</div>
      )}
    </div>
  ) : null;

  return (
    <div className={["workspaceListbox", `variant-${variant}`, className, open ? "open" : ""].filter(Boolean).join(" ")} ref={rootRef}>
      <button
        autoFocus={autoFocus}
        aria-controls={`${id}-listbox`}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        className={iconBefore ? "workspaceListboxTrigger" : "workspaceListboxTrigger noIcon"}
        disabled={disabled}
        onClick={toggleListbox}
        onKeyDown={handleKeyDown}
        ref={buttonRef}
        type="button"
      >
        {iconBefore && <span className="workspaceListboxTriggerIcon">{iconBefore}</span>}
        <span className="workspaceListboxValue">
          <strong>{selectedOption?.label ?? placeholder}</strong>
          {selectedOption?.description && <small>{selectedOption.description}</small>}
        </span>
        <ChevronDown aria-hidden="true" className="workspaceListboxChevron" size={17} />
      </button>
      {popover && typeof document !== "undefined" ? createPortal(popover, document.body) : popover}
    </div>
  );
}

function nextOptionIndex(
  selectedIndex: number,
  optionCount: number,
  direction: "first" | "last" | "next" | "previous"
) {
  if (direction === "first") {
    return 0;
  }

  if (direction === "last") {
    return optionCount - 1;
  }

  if (direction === "next") {
    return selectedIndex >= 0 ? Math.min(selectedIndex + 1, optionCount - 1) : 0;
  }

  return selectedIndex >= 0 ? Math.max(selectedIndex - 1, 0) : optionCount - 1;
}

function optionMatchesQuery(option: WorkspaceListboxOption, query: string) {
  return [
    option.searchText,
    option.value,
    textFromReactNode(option.label),
    textFromReactNode(option.description),
    textFromReactNode(option.meta)
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .includes(query);
}

function textFromReactNode(value: ReactNode): string {
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }

  return "";
}
