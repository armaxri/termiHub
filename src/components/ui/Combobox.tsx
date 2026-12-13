import React, { forwardRef, useId, useRef, useState } from "react";
import * as RadixPopover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { Input } from "./Input";
import { useModalPortalContainer } from "./Modal";
import "./ui.css";

/** One suggestion offered by a {@link Combobox}. */
export interface ComboboxOption {
  /** The text put into the field when this option is picked. */
  value: string;
  /** The option's main line in the list. */
  label: string;
  /** A second, quieter line under the label (e.g. the device behind a port). */
  description?: string;
}

/**
 * Props for the shared {@link Combobox} primitive: an editable text field with
 * a list of suggestions behind a visible chevron button.
 */
export interface ComboboxProps {
  /** Controlled text of the field. */
  value: string;
  /** Called with the new text, typed or picked from the list. */
  onChange: (value: string) => void;
  /** The suggestions. The field still accepts any text. */
  options: readonly ComboboxOption[];
  /** Accessible name of the chevron button, e.g. "Show detected ports". */
  toggleLabel: string;
  /** `id` of the input, so an external `<label htmlFor>` can point at it. */
  id?: string;
  /** Placeholder of the input. */
  placeholder?: string;
  /** Marks the field required for assistive tech. */
  "aria-required"?: boolean;
  /** Space-separated ids of elements describing the field. */
  "aria-describedby"?: string;
  /** Render the error state on the input. */
  error?: boolean;
  /** Disable the whole control. */
  disabled?: boolean;
  /**
   * Test hook on the input. The chevron gets `<testid>-toggle`, the open list
   * `<testid>-listbox`.
   */
  "data-testid"?: string;
}

/** The options whose value or label contains `query` (case-insensitive). */
function filterOptions(
  options: readonly ComboboxOption[],
  query: string | null
): readonly ComboboxOption[] {
  if (!query) return options;
  const needle = query.toLowerCase();
  return options.filter(
    (o) => o.value.toLowerCase().includes(needle) || o.label.toLowerCase().includes(needle)
  );
}

/**
 * The single shared editable combobox (#7455): an {@link Input} with a chevron
 * button that opens a list of suggestions, built on `@radix-ui/react-popover`
 * for anchoring, portalling and outside-click dismissal. It follows the WAI-ARIA
 * combobox pattern — focus stays in the input, `aria-activedescendant` names the
 * highlighted option. ArrowDown/ArrowUp open and move, Enter picks, Escape
 * closes. Typing narrows the list but any text is accepted, so a value nobody
 * listed (a virtual serial port, an uncommon path) can still be entered.
 */
export const Combobox = forwardRef<HTMLInputElement, ComboboxProps>(function Combobox(
  {
    value,
    onChange,
    options,
    toggleLabel,
    id,
    placeholder,
    error = false,
    disabled = false,
    ...rest
  },
  ref
) {
  const [open, setOpen] = useState(false);
  // The typed text the list is narrowed by; `null` shows every option.
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const anchorRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const portalContainer = useModalPortalContainer();
  const listId = useId();
  const testid = rest["data-testid"];
  const shown = filterOptions(options, query);
  const isOpen = open && shown.length > 0;
  const optionId = (index: number) => `${listId}-opt-${index}`;

  const setRefs = (node: HTMLInputElement | null) => {
    inputRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  };

  const openList = (nextQuery: string | null, from: "first" | "last" = "first") => {
    const list = filterOptions(options, nextQuery);
    if (list.length === 0) return;
    const current = list.findIndex((o) => o.value === value);
    setQuery(nextQuery);
    setActive(current >= 0 ? current : from === "first" ? 0 : list.length - 1);
    setOpen(true);
  };

  const close = () => {
    setOpen(false);
    setActive(-1);
  };

  const pick = (option: ComboboxOption) => {
    onChange(option.value);
    setQuery(null);
    close();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const down = e.key === "ArrowDown";
      if (!isOpen) {
        openList(null, down ? "first" : "last");
        return;
      }
      setActive((i) => (down ? Math.min(i + 1, shown.length - 1) : Math.max(i - 1, 0)));
    } else if (e.key === "Enter" && isOpen && active >= 0 && active < shown.length) {
      e.preventDefault();
      pick(shown[active]);
    } else if (e.key === "Escape" && isOpen) {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab" && isOpen) {
      close();
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value;
    onChange(text);
    if (text === "") {
      close();
      setQuery(null);
      return;
    }
    const list = filterOptions(options, text);
    setQuery(text);
    setActive(-1);
    setOpen(list.length > 0);
  };

  const handleToggle = () => {
    if (isOpen) close();
    else openList(null);
    inputRef.current?.focus();
  };

  return (
    <RadixPopover.Root open={isOpen} onOpenChange={(next) => (next ? openList(null) : close())}>
      <RadixPopover.Anchor asChild>
        <div ref={anchorRef} className="ui-combobox">
          <Input
            ref={setRefs}
            id={id}
            type="text"
            role="combobox"
            className="ui-combobox__input"
            value={value}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onBlur={close}
            placeholder={placeholder}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            aria-autocomplete="list"
            aria-expanded={isOpen}
            aria-controls={isOpen ? listId : undefined}
            aria-activedescendant={isOpen && active >= 0 ? optionId(active) : undefined}
            aria-required={rest["aria-required"] || undefined}
            aria-describedby={rest["aria-describedby"]}
            error={error}
            data-testid={testid}
          />
          <button
            type="button"
            className="ui-combobox__toggle"
            tabIndex={-1}
            aria-label={toggleLabel}
            aria-expanded={isOpen}
            aria-controls={isOpen ? listId : undefined}
            disabled={disabled || options.length === 0}
            // Keep focus (and the caret) in the input while the list opens.
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleToggle}
            data-testid={testid ? `${testid}-toggle` : undefined}
          >
            <ChevronDown width={14} height={14} aria-hidden="true" />
          </button>
        </div>
      </RadixPopover.Anchor>
      <RadixPopover.Portal container={portalContainer}>
        <RadixPopover.Content
          className="ui-combobox__content"
          // Radix marks popover content a dialog; here it only wraps the listbox.
          role="presentation"
          align="start"
          sideOffset={4}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            // The input and chevron sit outside the content; they manage it.
            if (anchorRef.current?.contains(e.target as Node)) e.preventDefault();
          }}
        >
          <ul
            id={listId}
            role="listbox"
            className="ui-combobox__list"
            aria-label={toggleLabel}
            data-testid={testid ? `${testid}-listbox` : undefined}
          >
            {shown.map((option, index) => (
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- WAI-ARIA combobox: focus stays in the input, whose arrow/Enter keys drive these options via aria-activedescendant
              <li
                key={option.value}
                id={optionId(index)}
                role="option"
                className="ui-combobox__option"
                aria-selected={option.value === value}
                data-active={index === active || undefined}
                data-value={option.value}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(index)}
                onClick={() => pick(option)}
              >
                <span className="ui-combobox__option-label">{option.label}</span>
                {option.description && (
                  <span className="ui-combobox__option-desc">{option.description}</span>
                )}
              </li>
            ))}
          </ul>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
});
