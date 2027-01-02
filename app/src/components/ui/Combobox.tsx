import React, { forwardRef, useCallback, useMemo, useRef, useState } from "react";
import * as RadixPopover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { useComboboxListNav } from "@/hooks/useComboboxListNav";
import { Chip } from "./Chip";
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
  /**
   * A short state chip beside the label, e.g. "Stopped" or "default" (#9505).
   * It is part of the option's accessible name.
   */
  chip?: string;
  /**
   * The heading this option is listed under, e.g. a Compose project (#9505).
   * Consecutive options with the same group share one heading; options
   * without a group are listed without one.
   */
  group?: string;
  /**
   * A small glyph before the label, e.g. a connection's icon (#9744). It is
   * decorative: the label names the option.
   */
  icon?: React.ReactNode;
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
  /** Accessible name of the field, when no visible label names it. */
  "aria-label"?: string;
  /** Marks the field required for assistive tech. */
  "aria-required"?: boolean;
  /** Space-separated ids of elements describing the field. */
  "aria-describedby"?: string;
  /** Render the error state on the input. */
  error?: boolean;
  /** Disable the whole control. */
  disabled?: boolean;
  /**
   * Whether `option` matches the typed `query`. Defaults to a case-insensitive
   * substring match on the value or label; a field can widen it, e.g. a
   * container matched by its image or an ID prefix (#9505).
   */
  filter?: (option: ComboboxOption, query: string) => boolean;
  /**
   * The text the field shows for `value`; defaults to `value` itself. A field
   * whose list names values (a shell kind listed by its display name)
   * shows that name once picked (#9654). Pair it with {@link parse}.
   */
  format?: (value: string) => string;
  /**
   * The value for the text typed into the field, the reverse of
   * {@link format}; defaults to the text itself.
   */
  parse?: (text: string) => string;
  /**
   * Test hook on the input. The chevron gets `<testid>-toggle`, the open list
   * `<testid>-listbox`.
   */
  "data-testid"?: string;
}

/** Whether `option`'s value or label contains `query` (case-insensitive). */
function defaultFilter(option: ComboboxOption, query: string): boolean {
  const needle = query.toLowerCase();
  return option.value.toLowerCase().includes(needle) || option.label.toLowerCase().includes(needle);
}

/** The options matching `query`; `null` keeps them all. */
function filterOptions(
  options: readonly ComboboxOption[],
  query: string | null,
  matches: (option: ComboboxOption, query: string) => boolean
): readonly ComboboxOption[] {
  if (!query) return options;
  return options.filter((o) => matches(o, query));
}

/** One run of consecutive options sharing a group, with its first index. */
interface OptionSection {
  group: string | undefined;
  start: number;
  options: readonly ComboboxOption[];
}

/** `options` cut into runs of the same {@link ComboboxOption.group}. */
function sectionsOf(options: readonly ComboboxOption[]): OptionSection[] {
  const sections: OptionSection[] = [];
  options.forEach((option, index) => {
    const last = sections[sections.length - 1];
    if (last && last.group === option.group) {
      (last.options as ComboboxOption[]).push(option);
    } else {
      sections.push({ group: option.group, start: index, options: [option] });
    }
  });
  return sections;
}

/**
 * The single shared editable combobox (#7455): an {@link Input} with a chevron
 * button that opens a list of suggestions, built on `@radix-ui/react-popover`
 * for anchoring, portalling and outside-click dismissal. It follows the WAI-ARIA
 * combobox pattern — focus stays in the input, `aria-activedescendant` names the
 * highlighted option, which is also the one marked `aria-selected`; the saved
 * value is marked `data-current`. Navigation is the shared
 * {@link useComboboxListNav} (#10272): ArrowDown/ArrowUp open and move, Home /
 * End and Page Up / Page Down jump, Enter picks, Escape closes, and the active
 * option is kept scrolled into view. Typing narrows the list but any text is
 * accepted, so a value nobody listed (a virtual serial port, an uncommon path)
 * can still be entered.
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
    filter = defaultFilter,
    format,
    parse,
    ...rest
  },
  ref
) {
  const [open, setOpen] = useState(false);
  // The typed text the list is narrowed by; `null` shows every option.
  const [query, setQuery] = useState<string | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const portalContainer = useModalPortalContainer();
  const testid = rest["data-testid"];
  const shown = useMemo(() => filterOptions(options, query, filter), [options, query, filter]);
  const isOpen = open && shown.length > 0;

  const setRefs = (node: HTMLInputElement | null) => {
    inputRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  };

  const close = () => setOpen(false);

  const pick = (option: ComboboxOption) => {
    onChange(option.value);
    setQuery(null);
    close();
  };

  // Keys the shared navigation leaves to the field: opening the closed list
  // with the arrows, and closing it on Tab.
  const handleUnhandledKey = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (isOpen) return;
      e.preventDefault();
      openList(null, e.key === "ArrowDown" ? "first" : "last");
    } else if (e.key === "Tab" && isOpen) {
      close();
    }
  };

  const nav = useComboboxListNav({
    items: shown,
    onSelect: pick,
    autocomplete: true,
    open: isOpen,
    homeEnd: true,
    onClose: close,
    onUnhandledKeyDown: handleUnhandledKey,
  });
  const { setActiveIndex } = nav;

  const openList = (nextQuery: string | null, from: "first" | "last" = "first") => {
    const list = filterOptions(options, nextQuery, filter);
    if (list.length === 0) return;
    const current = list.findIndex((o) => o.value === value);
    setQuery(nextQuery);
    setActiveIndex(current >= 0 ? current : from === "first" ? 0 : list.length - 1);
    setOpen(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Escape closes only the list, never the dialog the field sits in.
    if (e.key === "Escape" && isOpen) e.stopPropagation();
    nav.handleKeyDown(e);
  };

  // The list is portalled and mounts a beat after it opens, after the shared
  // hook already tried to scroll; bring the active option (the saved value it
  // opened on) into view once the listbox is in the document. The hook scrolls
  // on every later move.
  const activeIdRef = useRef(nav.activeId);
  activeIdRef.current = nav.activeId;
  const scrollActiveOnMount = useCallback((list: HTMLUListElement | null) => {
    const activeId = activeIdRef.current;
    if (!list || !activeId) return;
    // jsdom has no scrollIntoView, hence the optional call.
    document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, []);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value;
    onChange(parse ? parse(text) : text);
    if (text === "") {
      close();
      setQuery(null);
      return;
    }
    const list = filterOptions(options, text, filter);
    setQuery(text);
    setActiveIndex(-1);
    setOpen(list.length > 0);
  };

  const handleToggle = () => {
    if (isOpen) close();
    else openList(null);
    inputRef.current?.focus();
  };

  const renderOption = (option: ComboboxOption, index: number) => (
    // WAI-ARIA combobox: focus stays in the input, whose keys drive these
    // options via aria-activedescendant; the hook's props add hover and click.
    <li
      key={option.value}
      {...nav.getOptionProps(index)}
      role="option"
      aria-selected={index === nav.activeIndex}
      className="ui-combobox__option"
      data-active={index === nav.activeIndex || undefined}
      data-current={option.value === value || undefined}
      data-value={option.value}
      onMouseDown={(e) => e.preventDefault()}
    >
      <span className="ui-combobox__option-label">
        {option.icon}
        {option.label}
        {option.chip && (
          <Chip
            label={option.chip}
            data-testid={testid ? `${testid}-chip-${option.value}` : undefined}
          />
        )}
      </span>
      {option.description && <span className="ui-combobox__option-desc">{option.description}</span>}
    </li>
  );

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
            value={format ? format(value) : value}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onBlur={close}
            placeholder={placeholder}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            aria-autocomplete="list"
            aria-expanded={isOpen}
            aria-controls={isOpen ? nav.listId : undefined}
            aria-activedescendant={nav.activeId}
            aria-label={rest["aria-label"]}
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
            aria-controls={isOpen ? nav.listId : undefined}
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
            ref={scrollActiveOnMount}
            {...nav.listboxProps}
            className="ui-combobox__list"
            aria-label={toggleLabel}
            data-testid={testid ? `${testid}-listbox` : undefined}
          >
            {sectionsOf(shown).map((section) => {
              const items = section.options.map((option, offset) =>
                renderOption(option, section.start + offset)
              );
              if (section.group === undefined) return items;
              const groupLabelId = `${nav.listId}-group-${section.start}`;
              return (
                <li
                  key={`group-${section.start}`}
                  role="presentation"
                  className="ui-combobox__section"
                >
                  <div
                    id={groupLabelId}
                    className="ui-combobox__group-label"
                    data-testid={testid ? `${testid}-group` : undefined}
                  >
                    {section.group}
                  </div>
                  <ul role="group" className="ui-combobox__group" aria-labelledby={groupLabelId}>
                    {items}
                  </ul>
                </li>
              );
            })}
          </ul>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
});
