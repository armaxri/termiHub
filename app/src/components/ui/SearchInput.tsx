import { forwardRef } from "react";
import { Search, X } from "lucide-react";
import { Input, type InputProps } from "./Input";
import { ICON_SIZE } from "./iconSize";
import { isImeComposing } from "@/utils/imeComposition";
import { isEscapeHeldForSearch } from "./searchEscape";
import "./ui.css";

/**
 * Props for the shared {@link SearchInput} primitive. Extends {@link InputProps}
 * (minus the props this primitive owns: `type`, `value`, and `onChange`) so any
 * standard input attribute (`placeholder`, `aria-label`, `data-testid`, `size`,
 * …) is forwarded to the underlying {@link Input}.
 */
export interface SearchInputProps extends Omit<
  InputProps,
  "type" | "value" | "onChange" | "inline"
> {
  /** Current query text (controlled). */
  value: string;
  /**
   * Called with the new query string on every keystroke and when the clear
   * button is pressed. A thin wrapper over the native input's `onChange` that
   * hands back `event.target.value` directly, matching the `setQuery` shape the
   * search sites already use.
   */
  onValueChange: (value: string) => void;
  /**
   * Accessible label for the clear button. Defaults to `"Clear search"`. The
   * clear button only renders when `value` is non-empty.
   */
  clearLabel?: string;
  /**
   * Optional `data-testid` forwarded to the clear button. Lets a migrating site
   * keep the clear-button test hook its vitest tests or the Python system
   * harness (`tests/system/`) depend on (e.g. `connection-filter-clear`).
   */
  clearTestId?: string;
}

/**
 * The shared search-input primitive: a token-styled skin over {@link Input} with
 * a leading lucide search icon and a trailing clear button that appears while
 * the field is non-empty. Consolidates the wrapper + absolutely-positioned
 * `Search` icon + left-padded `Input` pattern that the sidebars and pickers each
 * hand-rolled.
 *
 * It renders a native `type="search"` field (implicit `role="searchbox"`); the
 * browser's built-in clear affordance is suppressed via CSS in favour of the
 * token-styled clear button. Compose it wherever a list needs a filter box —
 * pair it with the `useListFilter` hook for the query state + filtered list.
 *
 * Escape follows one rule in every search field (#9684): with a query, it
 * clears the query, keeps the focus in the field and stops the event, so a
 * surrounding dialog, popover or overlay stays open; on an empty field it does
 * nothing, so the event reaches whatever closes or leaves. It is explicit
 * rather than the browser's own clear of a search field, which not every
 * WebView does (#8576). A caller's `onKeyDown` runs first and can take the key
 * with `preventDefault()`; an IME composition keeps its Escape.
 */
export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { value, onValueChange, clearLabel = "Clear search", clearTestId, className, onKeyDown, ...rest },
  ref
) {
  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    // An Escape held for this field (searchEscape.ts) arrives default-prevented,
    // so see whether the caller takes the key by watching its preventDefault.
    let callerTook = false;
    if (onKeyDown) {
      const preventDefault = event.preventDefault;
      event.preventDefault = () => {
        callerTook = true;
        preventDefault.call(event);
      };
      onKeyDown(event);
      event.preventDefault = preventDefault;
    }
    if (callerTook || event.key !== "Escape" || !value || isImeComposing(event)) return;
    if (event.defaultPrevented && !isEscapeHeldForSearch(event.nativeEvent)) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    onValueChange("");
  };

  const wrapperClasses = [
    "ui-search-input",
    value ? "ui-search-input--clearable" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={wrapperClasses}>
      <Search size={ICON_SIZE.sm} className="ui-search-input__icon" aria-hidden="true" />
      <Input
        ref={ref}
        type="search"
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        onKeyDown={handleKeyDown}
        // SEARCH_INPUT_ATTR: the Escape guard in searchEscape.ts finds the field by it.
        data-ui-search-input=""
        {...rest}
      />
      {value ? (
        <button
          type="button"
          className="ui-search-input__clear"
          aria-label={clearLabel}
          data-testid={clearTestId}
          onClick={() => onValueChange("")}
        >
          <X size={ICON_SIZE.sm} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
});
