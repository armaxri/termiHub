import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button, InlineStatus, Input, Tooltip, TooltipLines } from "@/components/ui";
import { CollapsingBreadcrumbs } from "./FileBrowserBreadcrumbs";
import { FileBrowserDrivePicker } from "./FileBrowserDrivePicker";
import { isImeComposing } from "@/utils/imeComposition";
import { eventMatchesSingleBinding } from "@/services/keybindings";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { fromDisplayPath, toDisplayPath } from "@/utils/paths";
import { displayAddress, resolveTypedPath } from "@/utils/rawPath";
import { t } from "@/i18n/catalog";
import type { Platform } from "@/utils/platform";
import "./FileBrowserPathBar.css";

/**
 * Shortcut action that opens the path editor of the focused file browser or
 * transfer pane (#5540): Cmd+L / Ctrl+L, like file managers and browsers. It
 * never fires through the global shortcut engine (scope `file-browser`); the
 * surface owning the bar matches it with {@link isEditPathShortcut}.
 */
export const EDIT_PATH_ACTION = "edit-file-browser-path";

/** Whether `event` is the (possibly rebound) edit-path shortcut (#5540). */
export function isEditPathShortcut(event: React.KeyboardEvent | KeyboardEvent): boolean {
  const native = "nativeEvent" in event ? event.nativeEvent : event;
  if (native.isComposing) return false;
  return eventMatchesSingleBinding(native, EDIT_PATH_ACTION);
}

/** Shortcut actions of Back / Forward in a focused file browser or transfer pane (#7101). */
export const HISTORY_BACK_ACTION = "file-browser-back";
export const HISTORY_FORWARD_ACTION = "file-browser-forward";

/** A step through a browser's folder history (#7101). */
export type NavHistoryDirection = "back" | "forward";

/** True when the key goes to a text field (filter, path editor, rename). */
function targetsTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target.isContentEditable
  );
}

/**
 * Which history step a keydown in a file browser or transfer pane asks for
 * (#7101): the (possibly rebound) Back / Forward shortcut, Cmd+[ / Cmd+] on
 * macOS and Alt+Left / Alt+Right elsewhere. A key typed into a text field
 * stays there (Alt+Left moves by word in some fields).
 */
export function historyShortcut(
  event: React.KeyboardEvent | KeyboardEvent
): NavHistoryDirection | null {
  const native = "nativeEvent" in event ? event.nativeEvent : event;
  if (native.isComposing || targetsTextField(native.target)) return null;
  if (eventMatchesSingleBinding(native, HISTORY_BACK_ACTION)) return "back";
  if (eventMatchesSingleBinding(native, HISTORY_FORWARD_ACTION)) return "forward";
  return null;
}

/** Shortcut action of Undo in a focused file browser or transfer pane (#9600). */
export const FILE_UNDO_ACTION = "file-browser-undo";

/**
 * Whether a keydown in a file browser or transfer pane asks to undo the last
 * move or rename (#9600): Cmd/Ctrl+Z by default. A text field (filter, path,
 * new name) keeps the key for its own text.
 */
export function isFileUndoShortcut(event: React.KeyboardEvent | KeyboardEvent): boolean {
  const native = "nativeEvent" in event ? event.nativeEvent : event;
  if (native.isComposing || targetsTextField(native.target)) return false;
  return eventMatchesSingleBinding(native, FILE_UNDO_ACTION);
}

/**
 * Which history step a mouse button asks for (#7101): the back (4th, `button`
 * 3) and forward (5th, `button` 4) buttons many mice have.
 */
export function historyMouseButton(
  event: React.MouseEvent | MouseEvent
): NavHistoryDirection | null {
  if (event.button === 3) return "back";
  if (event.button === 4) return "forward";
  return null;
}

/** Imperative handle of {@link FileBrowserPathBar}. */
export interface FileBrowserPathBarHandle {
  /** Switch to the path editor with the full path selected. */
  startEditing: () => void;
}

interface FileBrowserPathBarProps {
  /** The path currently shown by the file browser. */
  currentPath: string;
  /** Navigate the browser to an absolute path. */
  onNavigate: (path: string) => void;
  /**
   * Prefix of every `data-testid` (default `file-browser`): the bar renders
   * `<prefix>-current-path`, `<prefix>-crumb-*`, `<prefix>-path-edit` and
   * `<prefix>-path-input`.
   */
  testIdPrefix?: string;
  /** Accessible name of the breadcrumbs (default "Path"); the editor adds "Edit". */
  label?: string;
  /** No path to show or edit yet (an unconnected transfer pane). */
  disabled?: boolean;
  /** Breadcrumb segments are drag-to-move drop targets (default `true`). */
  dropTargets?: boolean;
  /**
   * Copy the full path: a "Copy path" button at the end of the bar (#5833,
   * `<prefix>-path-copy`) and an entry in the folded segments' menu (#5624).
   */
  onCopyPath?: () => void;
  /**
   * Why the path cannot be copied, or `null` (#7852): a folder whose path is
   * not valid UTF-8. The "Copy path" button then stays, unavailable
   * (`aria-disabled`), with this reason as its tooltip; the folded segments'
   * menu drops its entry.
   */
  copyPathUnavailable?: string | null;
  /**
   * Set when `currentPath` is on the machine termiHub runs on: the platform
   * whose native form the bar shows (#7186). On Windows the tooltip and the
   * editor read `C:\Users\me` / `\\wsl$\Ubuntu`, and the editor accepts either
   * separator. Unset (a remote pane), paths are shown and read verbatim.
   * On Windows the bar also starts with the "This PC" drive menu (#7185).
   */
  localPlatform?: Platform;
}

/**
 * Editable breadcrumb path bar, shared by the sidebar file browser and the
 * transfer view's panes (#5521, #5541).
 *
 * In its default state it renders `currentPath` as a row of clickable
 * breadcrumb segments (each ancestor navigates to its cumulative path) that
 * folds its middle segments into "…" when the path is wider than the bar.
 * Clicking the current (leaf) folder or the empty space after the segments —
 * or pressing the edit-path shortcut, wired by the owning surface through the
 * imperative handle — switches to a free-text input holding the full path,
 * selected (#5540): Enter navigates to the typed path, Escape (or blur)
 * cancels. Both states keep the bar's control height, unless a current
 * folder wider than the bar wraps onto more lines (#5833). With `onCopyPath`,
 * a "Copy path" icon button sits at the bar's end, so the full path is one
 * click away in place (#5833).
 */
export const FileBrowserPathBar = forwardRef<FileBrowserPathBarHandle, FileBrowserPathBarProps>(
  function FileBrowserPathBar(
    {
      currentPath,
      onNavigate,
      testIdPrefix = "file-browser",
      label = "Path",
      disabled = false,
      dropTargets = true,
      onCopyPath,
      copyPathUnavailable,
      localPlatform,
    },
    ref
  ) {
    const show = useCallback(
      // A raw address (#7842) shows as its lossy text on any side.
      (path: string) => (localPlatform ? toDisplayPath(path, localPlatform) : displayAddress(path)),
      [localPlatform]
    );
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(() => show(currentPath));
    // Why the typed path was refused (#7866); the editor stays open meanwhile.
    const [error, setError] = useState<string | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    const startEditing = useCallback(() => {
      if (disabled) return;
      if (editing) {
        // Already editing (the shortcut again): re-select the whole path.
        inputRef.current?.focus();
        inputRef.current?.select();
        return;
      }
      setEditing(true);
    }, [disabled, editing]);

    useImperativeHandle(ref, () => ({ startEditing }), [startEditing]);

    useEffect(() => {
      if (editing) {
        setDraft(show(currentPath));
        setError(null);
        // Focus + select on the next frame so the freshly-mounted input is ready.
        requestAnimationFrame(() => {
          inputRef.current?.focus();
          inputRef.current?.select();
        });
      }
    }, [editing, currentPath, show]);

    const commit = () => {
      const typed = draft.trim();
      // The shown text of a raw folder (#7842) is not its address: left
      // unchanged it stays where it is instead of opening its lossy twin.
      if (typed === show(currentPath).trim()) {
        setEditing(false);
        return;
      }
      // A kept raw prefix keeps its bytes; any other U+FFFD is refused (#7866).
      const resolved = resolveTypedPath(
        localPlatform ? fromDisplayPath(typed, localPlatform) : typed,
        currentPath
      );
      if (resolved.kind === "lossy") {
        setError(t("files.typedPath.lossy"));
        return;
      }
      setEditing(false);
      const next = resolved.path;
      if (next && next !== currentPath) onNavigate(next);
    };

    const cancel = () => {
      setEditing(false);
      setError(null);
      setDraft(show(currentPath));
    };

    if (editing && !disabled) {
      return (
        <div className={`file-browser__path-bar${error ? " file-browser__path-bar--error" : ""}`}>
          <Input
            ref={inputRef}
            size="sm"
            className="file-browser__path-input"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setError(null);
            }}
            error={error !== null}
            aria-describedby={error ? `${testIdPrefix}-path-error` : undefined}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                commit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                // Escape only leaves the editor; it must not also close a
                // surrounding dialog or clear a selection.
                e.stopPropagation();
                cancel();
              }
            }}
            onBlur={cancel}
            aria-label={`Edit ${label.charAt(0).toLowerCase()}${label.slice(1)}`}
            data-testid={`${testIdPrefix}-path-input`}
          />
          {error && (
            <InlineStatus
              kind="error"
              role="alert"
              id={`${testIdPrefix}-path-error`}
              message={error}
              testId={`${testIdPrefix}-path-error`}
            />
          )}
        </div>
      );
    }

    return (
      <div
        className={`file-browser__path-bar${disabled ? " file-browser__path-bar--disabled" : ""}`}
      >
        {localPlatform === "windows" && !disabled && (
          <FileBrowserDrivePicker
            currentPath={currentPath}
            onNavigate={onNavigate}
            testIdPrefix={testIdPrefix}
          />
        )}
        <CollapsingBreadcrumbs
          currentPath={currentPath}
          onNavigate={onNavigate}
          onEdit={disabled ? undefined : startEditing}
          testIdPrefix={testIdPrefix}
          label={label}
          dropTargets={dropTargets}
          onCopyPath={copyPathUnavailable ? undefined : onCopyPath}
          formatPath={show}
        />
        {onCopyPath && !disabled && (
          // The full path, in its native form, is named here (#9874): the bar
          // carries no native title of its own over the crumbs.
          <Tooltip
            content={
              copyPathUnavailable || <TooltipLines lines={["Copy path", show(currentPath)]} />
            }
            side="bottom"
          >
            <Button
              variant="ghost"
              size="xs"
              iconOnly
              icon={<MEANING_ICONS.copyPath size={ICON_SIZE.xs} />}
              className="file-browser__path-copy"
              aria-label="Copy path"
              // Unavailable but still focusable and hoverable, so its tooltip
              // can say why (#7852).
              aria-disabled={copyPathUnavailable ? true : undefined}
              onClick={copyPathUnavailable ? undefined : onCopyPath}
              data-testid={`${testIdPrefix}-path-copy`}
            />
          </Tooltip>
        )}
      </div>
    );
  }
);
