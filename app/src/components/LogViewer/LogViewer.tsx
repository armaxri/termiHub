import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Trash2,
  Pause,
  Play,
  Save,
  ClipboardCopy,
  FileDown,
  Check,
  FolderOpen,
} from "lucide-react";
import { save } from "@/services/nativeDialog";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogEntry } from "@/types/terminal";
import {
  Button,
  ConfirmDialog,
  SearchInput,
  toast,
  EmptyState,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  MatchText,
  MenuItem,
  MenuSeparator,
  PaneNotice,
  SidebarNoResults,
} from "@/components/ui";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { getLogs, clearLogs, getLogFilePath, saveExportFile } from "@/services/api";
import { savedFileName, toastSavedFile } from "@/utils/savedFileToast";
import { onLogEntry } from "@/services/events";
import {
  clearFrontendLogHistory,
  frontendError,
  frontendWarn,
  onFrontendLog,
} from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { subscribeGuarded } from "@/hooks/useTauriListener";
import { findMatchRange, matchCountLabel, searchPlaceholder } from "@/utils/searchHighlight";
import { isMac } from "@/utils/platform";
import { isFindKey } from "@/utils/findKey";
import { MASKED_IDENTIFIERS_NOTE, redactForExport } from "@/utils/exportRedaction";
import { displayTimestamp, exportTimestamp, mergeChronological } from "./logTime";
import {
  copyLabel,
  entriesNoun,
  saveLabel,
  scopeDescription,
  type ExportScope,
} from "./exportScope";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { revealContainingFolder } from "@/components/TransferQueue/revealDownload";
import "./LogViewer.css";

/** The most entries the viewer keeps; older ones stay only in the log file (#7019). */
export const MAX_ENTRIES = 2000;

/**
 * Target the backend re-emits forwarded frontend WARN/ERROR entries under
 * (`record_frontend_log`), tagged with the forwarding window's label.
 */
const BACKEND_FRONTEND_ECHO_TARGET = "frontend";

/**
 * Whether `entry` is the backend echo of a frontend entry raised in THIS window.
 * The viewer already shows the direct `frontend::<module>` copy from this
 * window's frontend log history, so it drops that echo instead of listing every
 * frontend warning twice (#4327). Echoes from other windows are the
 * only way their warnings reach this viewer, so they are kept (#4535). An echo
 * without a window label cannot be attributed and is dropped, as before.
 */
function isOwnFrontendEcho(entry: LogEntry, ownWindow: string): boolean {
  if (entry.target !== BACKEND_FRONTEND_ECHO_TARGET) return false;
  return entry.window === undefined || entry.window === ownWindow;
}

/** Label of the window hosting this viewer, or `""` outside the Tauri runtime. */
function currentWindowLabel(): string {
  try {
    return getCurrentWindow().label;
  } catch {
    // No Tauri window (browser/test without the IPC): nothing to attribute to.
    return "";
  }
}

/** The target column: a cross-window echo also names the window it came from. */
function displayTarget(entry: LogEntry): string {
  return entry.window ? `${entry.target} (${entry.window})` : entry.target;
}

function capEntries(entries: LogEntry[]): LogEntry[] {
  return entries.length > MAX_ENTRIES ? entries.slice(entries.length - MAX_ENTRIES) : entries;
}

const LEVELS = ["ERROR", "WARN", "INFO", "DEBUG"] as const;
type LogLevel = (typeof LEVELS)[number];

interface LogViewerProps {
  isVisible: boolean;
}

/** Log Viewer panel — displays backend tracing logs in real time. */
export function LogViewer({ isVisible }: LogViewerProps) {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [activeLevels, setActiveLevels] = useState<Set<LogLevel>>(
    () => new Set(["ERROR", "WARN", "INFO", "DEBUG"])
  );
  const [search, setSearch] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  // Whether the 2000-entry cap has dropped older entries from this view (#7019).
  const [truncated, setTruncated] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Cmd/Ctrl+F anywhere in the Log Viewer focuses its search and selects its
  // text (#8574), as in Settings and the sidebar. Bound here, not globally, so
  // a focused terminal keeps the key for its own find.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isFindKey(e, isMac())) return;
      const input = searchRef.current;
      if (!input) return;
      e.preventDefault();
      // Keep the global shortcut handler (window) from also seeing the key.
      e.stopPropagation();
      input.focus();
      input.select();
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, []);

  // Load buffered logs and subscribe to real-time events
  useEffect(() => {
    let cancelled = false;
    const ownWindow = currentWindowLabel();
    const isOwnEcho = (entry: LogEntry) => isOwnFrontendEcho(entry, ownWindow);

    // Cap the list and remember when the cap dropped entries. Setting the flag
    // from an updater is idempotent, so StrictMode's double call is harmless.
    const capAndFlag = (list: LogEntry[]): LogEntry[] => {
      if (list.length > MAX_ENTRIES) setTruncated(true);
      return capEntries(list);
    };

    const addEntry = (entry: LogEntry) => {
      if (!cancelled) {
        setEntries((prev) => capAndFlag([...prev, entry]));
      }
    };

    // Seed from the frontend log history, replacing (not appending to) state so
    // StrictMode's second effect run cannot list the replayed entries twice.
    const replayed: LogEntry[] = [];
    let replaying = true;
    const unsubFrontend = onFrontendLog(
      (entry) => (replaying ? replayed.push(entry) : addEntry(entry)),
      { replayHistory: true }
    );
    replaying = false;
    setEntries(capAndFlag(replayed));

    getLogs(MAX_ENTRIES)
      .then((buffered) => {
        if (!cancelled) {
          // Interleave the backend backlog with the frontend entries already
          // shown by capture time, so the merged list is chronological (#4536).
          const backend = buffered.filter((entry) => !isOwnEcho(entry));
          setEntries((prev) => capAndFlag(mergeChronological(backend, prev)));
        }
      })
      .catch((err: unknown) => {
        // Live entries still stream in; only the backlog is missing. Say so in
        // the log itself (frontend entries reach this viewer directly).
        frontendWarn("log_viewer", `loading buffered backend logs failed: ${errorMessage(err)}`);
      });

    const unsubBackend = subscribeGuarded(
      () =>
        onLogEntry((entry) => {
          if (!isOwnEcho(entry)) addEntry(entry);
        }),
      "log_viewer",
      "backend log events"
    );

    return () => {
      cancelled = true;
      unsubBackend();
      unsubFrontend();
    };
  }, []);

  // Auto-scroll to bottom when new entries arrive
  useEffect(() => {
    if (autoScroll && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [entries, autoScroll]);

  const toggleLevel = useCallback((level: LogLevel) => {
    setActiveLevels((prev) => {
      const next = new Set(prev);
      if (next.has(level)) {
        next.delete(level);
      } else {
        next.add(level);
      }
      return next;
    });
  }, []);

  const handleClear = useCallback(async () => {
    try {
      await clearLogs();
      clearFrontendLogHistory();
      setEntries([]);
      setTruncated(false);
    } catch (err) {
      toast.failure({ title: "Couldn't clear logs", reason: err });
    }
  }, []);

  const handleSave = useCallback(async (entriesToSave: LogEntry[], scope: ExportScope) => {
    try {
      // Redact before the logs leave the app (#7017): a user saving
      // logs to attach to a bug report must not leak secrets, host names, IPs,
      // usernames or home paths. A failed redaction saves nothing.
      const content = await redactForExport(entriesToSave.map(formatEntry).join("\n"));
      const filePath = await save({
        title: scope.filtered ? "Save shown log entries" : "Save logs",
        defaultPath: scope.filtered ? "termihub-logs-filtered.txt" : "termihub-logs.txt",
        filters: [{ name: "Text", extensions: ["txt", "log"] }],
      });
      if (!filePath) return;
      // Atomic and verified (#10200): a failed save keeps the file that was there.
      await saveExportFile(filePath, content, { private: false, plainText: true });
      const what = scope.filtered ? "the shown log entries" : "the logs";
      toastSavedFile({
        title: `Saved ${what} ${savedFileName(filePath)}`,
        path: filePath,
        note: `${scopeDescription(scope)} ${MASKED_IDENTIFIERS_NOTE}`,
        testId: "log-viewer-saved",
      });
    } catch (err) {
      // A cancelled dialog resolves to null above; reaching here is a real failure.
      logFailure("save logs", err);
      toast.failure({ title: "Couldn't save logs", reason: err });
    }
  }, []);

  const handleCopyEntry = useCallback(async (entry: LogEntry) => {
    try {
      // Redact before copying to the clipboard (#7017). The Tauri
      // clipboard plugin, not navigator.clipboard, which rejects on
      // macOS/WKWebView when the window is not focused (#4327).
      await writeText(await redactForExport(formatEntry(entry)));
      // toast-policy: no-in-place-surface — the entry is on the clipboard
      toast.success("Log entry copied", { description: MASKED_IDENTIFIERS_NOTE });
    } catch (err) {
      logFailure("copy log entry", err);
      toast.failure({ title: "Couldn't copy log entry", reason: err });
    }
  }, []);

  const handleCopyAll = useCallback(async (entriesToCopy: LogEntry[], scope: ExportScope) => {
    try {
      // Redact before copying to the clipboard (#7017).
      const content = await redactForExport(entriesToCopy.map(formatEntry).join("\n"));
      await writeText(content);
      // toast-policy: no-in-place-surface — the logs are on the clipboard
      toast.success(scope.filtered ? "Shown log entries copied" : "Logs copied", {
        description: `${scopeDescription(scope)} ${MASKED_IDENTIFIERS_NOTE}`,
      });
    } catch (err) {
      logFailure("copy logs", err);
      toast.failure({ title: "Couldn't copy logs", reason: err });
    }
  }, []);

  const searchLower = search.toLowerCase();

  const filteredEntries = useMemo(
    () =>
      entries.filter((e) => {
        if (!activeLevels.has(e.level as LogLevel)) return false;
        if (searchLower && !entryMatchesSearch(e, searchLower)) return false;
        return true;
      }),
    [entries, activeLevels, searchLower]
  );

  const scope: ExportScope = {
    filtered: activeLevels.size < LEVELS.length || searchLower !== "",
    shown: filteredEntries.length,
    hidden: entries.length - filteredEntries.length,
  };

  // Restoring the levels and clearing the search are separate ways back
  // (#8574): Show all levels keeps the search, Clear search keeps the levels.
  const showAllLevels = useCallback(() => setActiveLevels(new Set(LEVELS)), []);
  const clearSearch = useCallback(() => setSearch(""), []);
  const levelsNarrowed = activeLevels.size < LEVELS.length;

  const openLogFolder = useCallback(async () => {
    try {
      const path = await getLogFilePath();
      if (!path) {
        toast.failure({
          title: "Couldn't open the log folder",
          reason: "This build has no log file on disk.",
        });
        return;
      }
      revealContainingFolder(path, "log_viewer", "open log folder");
    } catch (err) {
      logFailure("open log folder", err);
      toast.failure({ title: "Couldn't open the log folder", reason: err });
    }
  }, []);

  const nothingShown = filteredEntries.length === 0;

  return (
    <div ref={rootRef} className={`log-viewer ${!isVisible ? "log-viewer--hidden" : ""}`}>
      <div className="log-viewer__toolbar">
        <div className="log-viewer__level-filters" role="group" aria-label="Show log levels">
          {LEVELS.map((level) => {
            const on = activeLevels.has(level);
            return (
              <button
                key={level}
                type="button"
                aria-pressed={on}
                className={`log-viewer__level-filter log-viewer__level-filter--${level.toLowerCase()} ${
                  on ? "log-viewer__level-filter--active" : ""
                }`}
                onClick={() => toggleLevel(level)}
                title={on ? `Hide ${level} entries` : `Show ${level} entries`}
                data-testid={`log-viewer-level-${level.toLowerCase()}`}
              >
                <span className="log-viewer__level-filter-mark" aria-hidden="true">
                  {on ? <Check size={ICON_SIZE.xs} /> : null}
                </span>
                {level}
              </button>
            );
          })}
        </div>
        <SearchInput
          ref={searchRef}
          className="log-viewer__search"
          size="sm"
          placeholder={searchPlaceholder("log entries")}
          aria-label={searchPlaceholder("log entries")}
          aria-keyshortcuts="Escape Control+F Meta+F"
          value={search}
          onValueChange={setSearch}
          clearLabel="Clear log search"
          data-testid="log-viewer-search"
        />
        <div className="log-viewer__actions">
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            className={autoScroll ? "log-viewer__toolbar-action--active" : undefined}
            icon={autoScroll ? <Pause size={ICON_SIZE.sm} /> : <Play size={ICON_SIZE.sm} />}
            onClick={() => setAutoScroll((v) => !v)}
            title={autoScroll ? "Pause auto-scroll" : "Resume auto-scroll"}
          />
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<ClipboardCopy size={ICON_SIZE.sm} />}
            onClick={() => handleCopyAll(filteredEntries, scope)}
            disabled={nothingShown}
            title={copyLabel(scope)}
            aria-label={copyLabel(scope)}
            data-testid="log-viewer-copy"
          />
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<Save size={ICON_SIZE.sm} />}
            onClick={() => handleSave(filteredEntries, scope)}
            disabled={nothingShown}
            title={saveLabel(scope)}
            aria-label={saveLabel(scope)}
            data-testid="log-viewer-save"
          />
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<Trash2 size={ICON_SIZE.sm} />}
            onClick={() => setConfirmClear(true)}
            disabled={entries.length === 0}
            title="Clear logs"
            aria-label="Clear logs"
            data-testid="log-viewer-clear"
          />
        </div>
        <span className="log-viewer__count" data-testid="log-viewer-count">
          {searchLower !== ""
            ? // The one search count while searching (#8578); the level chips
              // alone narrow the list, which the count says against the total.
              matchCountLabel(filteredEntries.length)
            : scope.filtered
              ? `${filteredEntries.length} of ${entriesNoun(entries.length)}`
              : entriesNoun(entries.length)}
        </span>
      </div>
      {truncated && (
        <PaneNotice
          tone="warning"
          placement="stacked"
          icon={<MEANING_ICONS.warning className={MEANING_TONE_CLASS.warning} />}
          heading={`Showing the latest ${MAX_ENTRIES} entries. Older lines are in the log file.`}
          announce="polite"
          liveTestId="log-viewer-cap-notice-live"
          data-testid="log-viewer-cap-notice"
          actions={
            <Button
              variant="secondary"
              size="sm"
              icon={<FolderOpen size={ICON_SIZE.sm} />}
              onClick={openLogFolder}
              data-testid="log-viewer-open-log-folder"
            >
              Open log folder
            </Button>
          }
        />
      )}
      <div className="log-viewer__list" ref={listRef}>
        {nothingShown && entries.length > 0 && search !== "" ? (
          // The search hides everything: the shared no-results state names the
          // query and offers Clear search (#8574), plus Show all levels while
          // the level chips also narrow the list.
          <SidebarNoResults
            things="log entries"
            query={search}
            onClear={clearSearch}
            actions={levelsNarrowed ? showAllLevelsButton(showAllLevels) : undefined}
            data-testid="log-viewer-no-match"
            clearTestId="log-viewer-no-match-clear"
          />
        ) : nothingShown && entries.length > 0 ? (
          <EmptyState
            announce
            title={`${entriesNoun(entries.length)} hidden by the current filters`}
            action={showAllLevelsButton(showAllLevels)}
            data-testid="log-viewer-filtered-empty"
          />
        ) : nothingShown ? (
          <EmptyState title="No log entries" data-testid="log-viewer-empty" />
        ) : (
          filteredEntries.map((entry, i) => (
            <ContextMenuRoot key={i}>
              <ContextMenuTrigger asChild>
                <div className="log-viewer__entry">
                  <span className="log-viewer__timestamp">{displayTimestamp(entry)}</span>
                  <span className={`log-viewer__level log-viewer__level--${entry.level}`}>
                    <MatchText text={entry.level} match={findMatchRange(entry.level, search)} />
                  </span>
                  <span className="log-viewer__target" title={displayTarget(entry)}>
                    <MatchText
                      text={displayTarget(entry)}
                      match={findMatchRange(displayTarget(entry), search)}
                    />
                  </span>
                  <span className="log-viewer__message">
                    <MatchText text={entry.message} match={findMatchRange(entry.message, search)} />
                  </span>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <MenuItem onSelect={() => handleCopyEntry(entry)}>
                  <ClipboardCopy size={ICON_SIZE.sm} /> Copy entry
                </MenuItem>
                <MenuItem onSelect={() => handleCopyAll(filteredEntries, scope)}>
                  <ClipboardCopy size={ICON_SIZE.sm} /> {copyLabel(scope)}
                </MenuItem>
                <MenuSeparator />
                <MenuItem onSelect={() => handleSave(filteredEntries, scope)}>
                  <FileDown size={ICON_SIZE.sm} /> {saveLabel(scope)}
                </MenuItem>
              </ContextMenuContent>
            </ContextMenuRoot>
          ))
        )}
      </div>
      <ConfirmDialog
        confirmVariant="danger"
        open={confirmClear}
        variant="danger"
        title="Clear the log list?"
        message={`Clear ${entriesNoun(entries.length)} from this view? They are still in the log file.`}
        confirmLabel="Clear"
        onConfirm={async () => {
          setConfirmClear(false);
          await handleClear();
        }}
        onCancel={() => setConfirmClear(false)}
        testIdBase="log-viewer-clear"
      />
    </div>
  );
}

/** Turns every level chip back on; the search stays (#8574). */
function showAllLevelsButton(onClick: () => void): React.ReactElement {
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={onClick}
      data-testid="log-viewer-show-all-levels"
    >
      Show all levels
    </Button>
  );
}

/**
 * Record a failed export action as an ERROR entry in this log. The
 * caller raises the "Couldn't …" toast with its literal title (#7012).
 */
function logFailure(action: string, err: unknown): void {
  frontendError("log_viewer", `${action} failed: ${errorMessage(err)}`);
}

/**
 * Deliberately exact (case-insensitive) substring matching rather than the shared
 * diacritic-insensitive `itemMatchesQuery` (#4582): log
 * search is used to find literal tokens (error codes, paths, module targets) in
 * a buffer that can hold thousands of lines and is re-filtered on every new entry,
 * so the cheap `includes()` keeps the filter fast and never folds characters a
 * user is grepping for.
 */
function entryMatchesSearch(entry: LogEntry, searchLower: string): boolean {
  return (
    entry.message.toLowerCase().includes(searchLower) ||
    displayTarget(entry).toLowerCase().includes(searchLower) ||
    entry.level.toLowerCase().includes(searchLower)
  );
}

/**
 * One exported (saved/copied) log line. Exports use ISO-8601 UTC timestamps so
 * a log attached to a bug report is unambiguous across time zones (#4536); the
 * on-screen rows show the locale-formatted local time instead.
 */
function formatEntry(entry: LogEntry): string {
  return `${exportTimestamp(entry)} [${entry.level}] ${displayTarget(entry)}: ${entry.message}`;
}
