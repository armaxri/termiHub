import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Trash2, Pause, Play, Save, ClipboardCopy, FileDown } from "lucide-react";
import { save } from "@/services/nativeDialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogEntry } from "@/types/terminal";
import {
  Button,
  SearchInput,
  toast,
  EmptyState,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuItem,
  MenuSeparator,
} from "@/components/ui";
import { getLogs, clearLogs } from "@/services/api";
import { onLogEntry } from "@/services/events";
import {
  clearFrontendLogHistory,
  frontendError,
  frontendWarn,
  onFrontendLog,
} from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { subscribeGuarded } from "@/hooks/useTauriListener";
import { MASKED_IDENTIFIERS_NOTE, redactForExport } from "@/utils/exportRedaction";
import { displayTimestamp, exportTimestamp, mergeChronological } from "./logTime";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./LogViewer.css";

const MAX_ENTRIES = 2000;

/**
 * Target the backend re-emits forwarded frontend WARN/ERROR entries under
 * (`record_frontend_log`, OBS-001), tagged with the forwarding window's label.
 */
const BACKEND_FRONTEND_ECHO_TARGET = "frontend";

/**
 * Whether `entry` is the backend echo of a frontend entry raised in THIS window.
 * The viewer already shows the direct `frontend::<module>` copy from this
 * window's frontend log history, so it drops that echo instead of listing every
 * frontend warning twice (#4327, OBS2-004). Echoes from other windows are the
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
  const listRef = useRef<HTMLDivElement>(null);

  // Load buffered logs and subscribe to real-time events
  useEffect(() => {
    let cancelled = false;
    const ownWindow = currentWindowLabel();
    const isOwnEcho = (entry: LogEntry) => isOwnFrontendEcho(entry, ownWindow);

    const addEntry = (entry: LogEntry) => {
      if (!cancelled) {
        setEntries((prev) => capEntries([...prev, entry]));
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
    setEntries(capEntries(replayed));

    getLogs(MAX_ENTRIES)
      .then((buffered) => {
        if (!cancelled) {
          // Interleave the backend backlog with the frontend entries already
          // shown by capture time, so the merged list is chronological (#4536).
          const backend = buffered.filter((entry) => !isOwnEcho(entry));
          setEntries((prev) => capEntries(mergeChronological(backend, prev)));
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
    } catch (err) {
      toast.failure({ title: "Couldn't clear logs", reason: err });
    }
  }, []);

  const handleSave = useCallback(async (entriesToSave: LogEntry[]) => {
    try {
      // Redact before the logs leave the app (OBS-008, #7017): a user saving
      // logs to attach to a bug report must not leak secrets, host names, IPs,
      // usernames or home paths. A failed redaction saves nothing.
      const content = await redactForExport(entriesToSave.map(formatEntry).join("\n"));
      const filePath = await save({
        title: "Save logs",
        defaultPath: "termihub-logs.txt",
        filters: [{ name: "Text", extensions: ["txt", "log"] }],
      });
      if (!filePath) return;
      await writeTextFile(filePath, content);
      // toast-policy: no-in-place-surface — the logs are a file on disk
      toast.success("Logs saved", { description: `${filePath}. ${MASKED_IDENTIFIERS_NOTE}` });
    } catch (err) {
      // A cancelled dialog resolves to null above; reaching here is a real failure.
      logFailure("save logs", err);
      toast.failure({ title: "Couldn't save logs", reason: err });
    }
  }, []);

  const handleCopyEntry = useCallback(async (entry: LogEntry) => {
    try {
      // Redact before copying to the clipboard (OBS-008, #7017). The Tauri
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

  const handleCopyAll = useCallback(async (entriesToCopy: LogEntry[]) => {
    try {
      // Redact before copying to the clipboard (OBS-008, #7017).
      const content = await redactForExport(entriesToCopy.map(formatEntry).join("\n"));
      await writeText(content);
      const count = entriesToCopy.length;
      // toast-policy: no-in-place-surface — the logs are on the clipboard
      toast.success("Logs copied", {
        description: `${count} ${count === 1 ? "entry" : "entries"}. ${MASKED_IDENTIFIERS_NOTE}`,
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

  return (
    <div className={`log-viewer ${!isVisible ? "log-viewer--hidden" : ""}`}>
      <div className="log-viewer__toolbar">
        <div className="log-viewer__level-filters">
          {LEVELS.map((level) => (
            <button
              key={level}
              className={`log-viewer__level-filter log-viewer__level-filter--${level.toLowerCase()} ${
                activeLevels.has(level) ? "log-viewer__level-filter--active" : ""
              }`}
              onClick={() => toggleLevel(level)}
              title={`Toggle ${level} logs`}
            >
              {level}
            </button>
          ))}
        </div>
        <SearchInput
          className="log-viewer__search"
          size="sm"
          placeholder="Search logs…"
          aria-label="Search logs"
          value={search}
          onValueChange={setSearch}
          clearLabel="Clear log search"
        />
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
          icon={<Save size={ICON_SIZE.sm} />}
          onClick={() => handleSave(filteredEntries)}
          title="Save logs to file"
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<Trash2 size={ICON_SIZE.sm} />}
          onClick={handleClear}
          title="Clear logs"
        />
        <span className="log-viewer__count">{filteredEntries.length} entries</span>
      </div>
      <div className="log-viewer__list" ref={listRef}>
        {filteredEntries.length === 0 ? (
          <EmptyState title="No log entries" data-testid="log-viewer-empty" />
        ) : (
          filteredEntries.map((entry, i) => (
            <ContextMenuRoot key={i}>
              <ContextMenuTrigger asChild>
                <div className="log-viewer__entry">
                  <span className="log-viewer__timestamp">{displayTimestamp(entry)}</span>
                  <span className={`log-viewer__level log-viewer__level--${entry.level}`}>
                    {entry.level}
                  </span>
                  <span className="log-viewer__target">{displayTarget(entry)}</span>
                  <span className="log-viewer__message">{entry.message}</span>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <MenuItem onSelect={() => handleCopyEntry(entry)}>
                  <ClipboardCopy size={ICON_SIZE.sm} /> Copy entry
                </MenuItem>
                <MenuItem onSelect={() => handleCopyAll(filteredEntries)}>
                  <ClipboardCopy size={ICON_SIZE.sm} /> Copy all logs
                </MenuItem>
                <MenuSeparator />
                <MenuItem onSelect={() => handleSave(filteredEntries)}>
                  <FileDown size={ICON_SIZE.sm} /> Save all logs
                </MenuItem>
              </ContextMenuContent>
            </ContextMenuRoot>
          ))
        )}
      </div>
    </div>
  );
}

/**
 * Record a failed export action as an ERROR entry in this log (OBS2-006). The
 * caller raises the "Couldn't …" toast with its literal title (#7012).
 */
function logFailure(action: string, err: unknown): void {
  frontendError("log_viewer", `${action} failed: ${errorMessage(err)}`);
}

/**
 * Deliberately exact (case-insensitive) substring matching rather than the shared
 * diacritic-insensitive `itemMatchesQuery` (#4582, as LIBFE2-005 allows): log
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
