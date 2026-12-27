import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { FileDown } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button, EmptyState, MatchText, Modal, SearchInput } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useListFilter, type ListFilterFields } from "@/hooks/useListFilter";
import { errorMessage } from "@/utils/errorMessage";
import { findMatchRange, noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";
import "./SshConfigImportDialog.css";

/**
 * The search box shows once the config lists more hosts than this (#9360): a
 * handful of hosts is quicker to scan than to search.
 */
export const SSH_CONFIG_SEARCH_FROM = 9;

/** The file both pickers read, as the user knows it. */
export const SSH_CONFIG_FILE = "~/.ssh/config";

/** What a picker row shows under the host alias. */
export interface SshConfigHostRow {
  /** The resolved target or hop chain, one line. */
  target: ReactNode;
  /** A tag beside the alias (e.g. "Connects directly"); it joins the row's name. */
  badge?: ReactNode;
  /** More under the target line (e.g. the directives the import drops). */
  extra?: ReactNode;
  /** Id of an element that describes the row (its warnings). */
  describedBy?: string;
}

/** Props for {@link SshConfigHostPicker}. */
export interface SshConfigHostPickerProps<T extends { name: string }> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The dialog's title. */
  title: string;
  /** The dialog's one-sentence description. */
  description: string;
  /**
   * Reads the config. Called on every open and on Try again; a rejection shows
   * its reason. Pass a stable reference (the api function itself).
   */
  load: () => Promise<T[] | null | undefined>;
  /** The texts a search matches, the alias first (alias, host, user). Stable. */
  searchFields: ListFilterFields<T>;
  /** The row's lines under the alias. `rowId` prefixes ids the row may hand out. */
  renderRow: (item: T, rowId: string) => SshConfigHostRow;
  /** The user picked `item`. The picker does not close itself. */
  onPick: (item: T) => void;
  /** Title of the empty state, e.g. "No hosts were found in ~/.ssh/config." */
  emptyTitle: string;
  /**
   * Prefix of the test ids: `<prefix>-dialog`, `-loading`, `-error`,
   * `-error-reason`, `-retry`, `-empty`, `-search`, `-no-match`, `-list`,
   * `-host-<alias>`.
   */
  testIdPrefix: string;
  /** Extra dialogs the caller stacks over the picker (e.g. a confirmation). */
  children?: ReactNode;
}

type LoadState<T> =
  | { status: "loading" }
  | { status: "ready"; items: T[] }
  | { status: "error"; reason: string };

/** Props for {@link SshConfigReadFailure}. */
export interface SshConfigReadFailureProps {
  /** Why the read failed, as the backend said it (`errorMessage(err)`). */
  reason: string;
  /** Reads the config again. */
  onRetry: () => void;
  /** Test ids: `<prefix>-error`, `<prefix>-error-reason`, `<prefix>-retry`. */
  testIdPrefix: string;
}

/**
 * The failure state of every `~/.ssh/config` reader (#9360, #9366): the
 * backend's reason and Try again. The editor's {@link SshConfigHostPicker} and
 * the Settings bulk importer both render it, so a failed read looks the same.
 */
export function SshConfigReadFailure({ reason, onRetry, testIdPrefix }: SshConfigReadFailureProps) {
  return (
    <EmptyState
      variant="panel"
      tone="failure"
      icon={<MEANING_ICONS.failure size={ICON_SIZE.lg} aria-hidden />}
      title={`Couldn't read ${SSH_CONFIG_FILE}.`}
      description={<span data-testid={`${testIdPrefix}-error-reason`}>{reason}</span>}
      announce="alert"
      action={
        <Button
          variant="primary"
          size="sm"
          icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
          onClick={onRetry}
          data-testid={`${testIdPrefix}-retry`}
        >
          Try again
        </Button>
      }
      data-testid={`${testIdPrefix}-error`}
    />
  );
}

/**
 * The empty state of every `~/.ssh/config` reader (#9360, #9366): names the
 * file read and says that `Include`d files count. Test id `<prefix>-empty`.
 */
export function SshConfigEmpty({ title, testIdPrefix }: { title: string; testIdPrefix: string }) {
  return (
    <EmptyState
      variant="panel"
      icon={<MEANING_ICONS.host size={ICON_SIZE.lg} aria-hidden />}
      title={title}
      description={`termiHub read ${SSH_CONFIG_FILE} and every file it pulls in with Include.`}
      data-testid={`${testIdPrefix}-empty`}
    />
  );
}

/** A key that types text: one character, no shortcut modifier. */
function isTypedChar(e: KeyboardEvent): boolean {
  return e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey;
}

/**
 * The one "pick a host from ~/.ssh/config" dialog (#9360). The editor's
 * "Fill from ~/.ssh/config…" beside Host (whole host) and the jump-host
 * section's import (jump chain) both render through it, so they share one
 * look and one implementation.
 *
 * - Lists the hosts as rows: alias, then the caller's target line, badge and
 *   extras. A row's button is named by its alias, target and badge.
 * - With {@link SSH_CONFIG_SEARCH_FROM} or more hosts a search box sits
 *   above the list and takes focus; it matches alias, host and user (the
 *   shared list search). Enter picks the first match, ArrowDown moves into the
 *   list, and typing on a row continues the search.
 * - Without the search box, typing a letter on the list jumps to the next host
 *   whose alias starts with it.
 * - A failed read shows the backend's reason and Try again, which reads again.
 * - An empty config names the file read and says that `Include`d files count.
 */
export function SshConfigHostPicker<T extends { name: string }>({
  open,
  onOpenChange,
  title,
  description,
  load,
  searchFields,
  renderRow,
  onPick,
  emptyTitle,
  testIdPrefix,
  children,
}: SshConfigHostPickerProps<T>) {
  const [state, setState] = useState<LoadState<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const baseId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const items = state.status === "ready" ? state.items : [];
  const { query, setQuery, filtered } = useListFilter(items, searchFields);
  const showSearch = items.length >= SSH_CONFIG_SEARCH_FROM;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setState({ status: "loading" });
    load()
      .then((loaded) => {
        if (!cancelled) setState({ status: "ready", items: loaded ?? [] });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ status: "error", reason: errorMessage(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [open, attempt, load]);

  // A new open starts with an empty search.
  useEffect(() => {
    if (open) setQuery("");
  }, [open, setQuery]);

  // Focus the search box once it appears (the list loads after the dialog opens).
  useEffect(() => {
    if (showSearch) searchRef.current?.focus();
  }, [showSearch]);

  const rowButtons = (): HTMLButtonElement[] =>
    Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-host]") ?? []);

  const handleSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && filtered.length > 0) {
      e.preventDefault();
      onPick(filtered[0]);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      rowButtons()[0]?.focus();
    }
  };

  const handleRowKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const buttons = rowButtons();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = at + (e.key === "ArrowDown" ? 1 : -1);
      if (next < 0) searchRef.current?.focus();
      else buttons[Math.min(next, buttons.length - 1)]?.focus();
      return;
    }
    if (!isTypedChar(e)) return;
    e.preventDefault();
    if (showSearch) {
      // Typing on a row continues the search.
      setQuery(query + e.key);
      searchRef.current?.focus();
      return;
    }
    // Type-ahead: the next host whose alias starts with the letter.
    const key = e.key.toLowerCase();
    for (let step = 1; step <= buttons.length; step++) {
      const candidate = buttons[(at + step) % buttons.length];
      if (candidate.dataset.host?.toLowerCase().startsWith(key)) {
        candidate.focus();
        return;
      }
    }
  };

  const trimmedQuery = query.trim();

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      anchor={showSearch ? "top" : undefined}
      initialFocusRef={showSearch ? searchRef : undefined}
      data-testid={`${testIdPrefix}-dialog`}
    >
      {state.status === "loading" && (
        <p className="ssh-config-import__status" data-testid={`${testIdPrefix}-loading`}>
          Reading {SSH_CONFIG_FILE}…
        </p>
      )}

      {state.status === "error" && (
        <SshConfigReadFailure
          reason={state.reason}
          onRetry={() => setAttempt((n) => n + 1)}
          testIdPrefix={testIdPrefix}
        />
      )}

      {state.status === "ready" && items.length === 0 && (
        <SshConfigEmpty title={emptyTitle} testIdPrefix={testIdPrefix} />
      )}

      {showSearch && (
        <SearchInput
          ref={searchRef}
          className="ssh-config-import__search"
          value={query}
          onValueChange={setQuery}
          onKeyDown={handleSearchKey}
          placeholder={searchPlaceholder("hosts")}
          aria-label={searchPlaceholder("hosts")}
          aria-controls={`${baseId}-list`}
          clearLabel="Clear host search"
          data-testid={`${testIdPrefix}-search`}
        />
      )}

      {showSearch && filtered.length === 0 && (
        <EmptyState
          announce
          title={noResultsLabel("hosts", query)}
          data-testid={`${testIdPrefix}-no-match`}
        />
      )}

      {filtered.length > 0 && (
        <ul
          ref={listRef}
          id={`${baseId}-list`}
          className="ssh-config-import__list"
          data-testid={`${testIdPrefix}-list`}
        >
          {filtered.map((item, index) => {
            const rowId = `${baseId}-row-${index}`;
            const row = renderRow(item, rowId);
            const labelledBy = [
              `${rowId}-name`,
              `${rowId}-target`,
              row.badge ? `${rowId}-badge` : null,
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <li key={item.name}>
                <button
                  type="button"
                  className="ssh-config-import__row"
                  onClick={() => onPick(item)}
                  onKeyDown={handleRowKey}
                  aria-labelledby={labelledBy}
                  aria-describedby={row.describedBy}
                  data-host={item.name}
                  data-testid={`${testIdPrefix}-host-${item.name}`}
                >
                  <FileDown
                    size={ICON_SIZE.sm}
                    aria-hidden
                    className="ssh-config-import__row-icon"
                  />
                  <span className="ssh-config-import__row-text">
                    <span className="ssh-config-import__row-head">
                      <span id={`${rowId}-name`} className="ssh-config-import__row-name">
                        <MatchText
                          text={item.name}
                          match={trimmedQuery ? findMatchRange(item.name, trimmedQuery) : null}
                        />
                      </span>
                      {row.badge && <span id={`${rowId}-badge`}>{row.badge}</span>}
                    </span>
                    <span id={`${rowId}-target`} className="ssh-config-import__row-chain">
                      {row.target}
                    </span>
                    {row.extra}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {children}
    </Modal>
  );
}
