import { useEffect, useId, useMemo, useRef, useState } from "react";
import { CornerDownLeft } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Button, Input, Tooltip } from "@/components/ui";
import type { ConnectionConfig } from "@/types/terminal";
import type { SessionHistoryEntry } from "@/types/sessionHistory";
import {
  parseQuickConnectInput,
  quickConnectConfig,
  quickConnectUserError,
  type QuickConnectDefaults,
} from "@/utils/quickConnect";
import { sessionHistoryTitle } from "@/utils/sessionHistoryTitle";
import { formatRelativeTime } from "@/utils/formatters";
import { itemMatchesQuery } from "@/hooks/useListFilter";
import { useComboboxListNav } from "@/hooks/useComboboxListNav";
import { clock, type TimerHandle } from "@/utils/clock";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
/** Maximum autocomplete suggestions shown below the quick-connect input. */
const MAX_SUGGESTIONS = 6;

/** Searchable text of a suggestion: the session title and its `user@host` key. */
function suggestionFields(entry: SessionHistoryEntry): string[] {
  return [entry.title, entry.dedupKey];
}

interface QuickConnectBarProps {
  /** History used to drive the autocomplete dropdown. */
  history: SessionHistoryEntry[];
  /**
   * What a quick connect starts from (#9356): the SSH type and Settings'
   * defaults. Its Default user fills in when the input omits `user@`.
   */
  defaults?: QuickConnectDefaults;
  /** Open a connection for the given config/title (quick-connect or a suggestion). */
  onConnect: (config: ConnectionConfig, title: string) => void;
  /** Focus the field when it mounts (it was just opened from the toolbar). */
  autoFocus?: boolean;
  /**
   * The field is done (#8179): it connected, Escape left it empty, or it lost
   * focus while empty. The toolbar then shows its "Quick connect…" action again.
   */
  onClose?: (reason: QuickConnectCloseReason) => void;
}

/** Why the quick-connect field closed: see {@link QuickConnectBarProps.onClose}. */
export type QuickConnectCloseReason = "connect" | "escape" | "blur";

/**
 * A compact `user@host[:port]` entry bar for fast SSH re-connection, with an
 * autocomplete dropdown drawn from the session history. Pressing Enter (or the
 * connect button) parses the input and opens an SSH tab; a suggestion click
 * re-opens that exact history entry.
 *
 * It lives in Recent's toolbar strip, opened by its "Quick connect…" action, so
 * it never stacks over the search as a second look-alike field (#8179).
 */
export function QuickConnectBar({
  history,
  defaults,
  onConnect,
  autoFocus,
  onClose,
}: QuickConnectBarProps) {
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  // Why the typed text cannot be connected to, shown under the field (#9356).
  const [error, setError] = useState<string | null>(null);
  const baseId = useId();
  const listId = `${baseId}-suggestions`;
  const errorId = `${baseId}-error`;
  const inputRef = useRef<HTMLInputElement>(null);
  // Tracks the pending blur timer so it can be cancelled on re-blur or unmount.
  const blurTimerRef = useRef<TimerHandle | null>(null);

  // Cancel any pending blur timer on unmount so it never fires setState after
  // the component is gone (which reds test teardown — see #3109).
  useEffect(
    () => () => {
      if (blurTimerRef.current !== null) {
        clock.clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
      }
    },
    []
  );

  // Opened from the toolbar's action: the caret goes straight into the field.
  // The field mounts once per click of the action, so this runs on open.
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  const suggestions = useMemo(() => {
    const q = value.trim();
    if (!q) return [];
    return history
      .filter((e) => e.connectionType === "ssh" && itemMatchesQuery(e, suggestionFields, q))
      .slice(0, MAX_SUGGESTIONS);
  }, [history, value]);

  const submit = () => {
    const parsed = parseQuickConnectInput(value, defaults?.settings.defaultUser);
    const problem = parsed.ok ? quickConnectUserError(parsed.target) : parsed.error;
    if (!parsed.ok || problem) {
      setError(problem);
      inputRef.current?.focus();
      return;
    }
    const config = quickConnectConfig(parsed.target, defaults);
    onConnect(config, sessionHistoryTitle("ssh", config));
    setValue("");
    setError(null);
    setFocused(false);
    inputRef.current?.blur();
    onClose?.("connect");
  };

  const connectSuggestion = (entry: SessionHistoryEntry) => {
    onConnect(entry.config, entry.title);
    setValue("");
    setError(null);
    setFocused(false);
    inputRef.current?.blur();
    onClose?.("connect");
  };

  const showDropdown = focused && suggestions.length > 0;

  // Shared combobox keyboard navigation (#4646). Nothing is highlighted until the
  // arrow keys move into the list (exposed via aria-activedescendant, #4330), so
  // Enter submits the typed text; a changed suggestion list clears the highlight.
  const nav = useComboboxListNav({
    items: suggestions,
    onSelect: connectSuggestion,
    resetKey: suggestions,
    listId,
    autocomplete: true,
    open: showDropdown,
    onUnhandledKeyDown: (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      } else if (e.key === "Escape") {
        // The first Escape clears what was typed; on an empty field it closes.
        if (value === "") onClose?.("escape");
        else {
          setValue("");
          setError(null);
        }
      }
    },
  });

  return (
    <div className="recent-sessions__quick-connect">
      <div className="recent-sessions__quick-connect-row">
        <MEANING_ICONS.connect
          size={ICON_SIZE.sm}
          className="recent-sessions__quick-connect-icon"
          aria-hidden="true"
        />
        <Input
          ref={inputRef}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          onFocus={() => setFocused(true)}
          // Delay so a suggestion mousedown can register before the list unmounts.
          onBlur={() => {
            if (blurTimerRef.current !== null) {
              clock.clearTimeout(blurTimerRef.current);
            }
            blurTimerRef.current = clock.setTimeout(() => {
              blurTimerRef.current = null;
              setFocused(false);
              // Leaving an empty field closes it; typed text is kept open.
              if (inputRef.current?.value === "") onClose?.("blur");
            }, 120);
          }}
          // Unlike the search (#8179): ⚡ icon, address shape, and it sits in the toolbar.
          placeholder="user@host[:port]"
          aria-label="Quick connect"
          {...nav.inputProps}
          aria-expanded={showDropdown}
          error={error !== null}
          aria-describedby={error !== null ? errorId : undefined}
          data-testid="quick-connect-input"
        />
        {/* Shown once there is something to connect to: the empty field keeps
            the strip's width for its placeholder at the minimum sidebar width. */}
        {value !== "" && (
          <Tooltip content="Connect" side="top">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<CornerDownLeft size={ICON_SIZE.sm} />}
              aria-label="Connect"
              data-testid="quick-connect-submit"
              onClick={submit}
            />
          </Tooltip>
        )}
      </div>
      {error !== null && (
        <span
          className="ui-field__msg recent-sessions__quick-connect-error"
          id={errorId}
          role="alert"
          data-testid="quick-connect-error"
        >
          <MEANING_ICONS.failure
            className={`ui-field__msg-icon ${MEANING_TONE_CLASS.failure}`}
            aria-hidden="true"
          />
          {error}
        </span>
      )}
      {showDropdown && (
        <ul
          {...nav.listboxProps}
          className="recent-sessions__autocomplete"
          aria-label="Matching sessions"
          data-testid="quick-connect-suggestions"
        >
          {suggestions.map((entry, index) => {
            // Connecting happens on mousedown (before the input's blur handler),
            // so the hook's click handler is not used here. The option's role and
            // state are spelled out so the a11y lint sees them.
            const {
              onClick: _onClick,
              role: _role,
              "aria-selected": selected,
              ...optionProps
            } = nav.getOptionProps(index);
            return (
              <li
                key={entry.dedupKey}
                role="option"
                aria-selected={selected}
                {...optionProps}
                className={`recent-sessions__autocomplete-item${
                  index === nav.activeIndex ? " recent-sessions__autocomplete-item--active" : ""
                }`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  connectSuggestion(entry);
                }}
                data-testid={`quick-connect-suggestion-${entry.dedupKey}`}
              >
                <span className="recent-sessions__autocomplete-title">
                  <CutName text={entry.title} tooltip />
                </span>
                <span className="recent-sessions__autocomplete-time">
                  {formatRelativeTime(new Date(entry.lastUsed).toISOString())}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
