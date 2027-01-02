import type { FileEntry } from "@/types/connection";
import type { FileListSort } from "@/types/generated/FileListSort";
import type { FileSortKey } from "@/types/generated/FileSortKey";
import type { SortDirection } from "@/types/generated/SortDirection";
import { compareNames } from "@/utils/locale";
import { joinPath, parentDir } from "@/utils/paths";
import { isRawAddress, rawCrumbs } from "@/utils/rawPath";
import { textFieldsMatchQuery } from "@/utils/searchMatching";

// The sort types come from the persisted Rust settings types (#10180), so the
// saved `layout.fileBrowserSort` / `layout.transferSort` and the lists agree.
export type { FileListSort, FileSortKey, SortDirection };

/** A single clickable segment of a breadcrumb path bar. */
export interface PathCrumb {
  /** Human-readable label shown in the crumb (e.g. `home`, `C:`, `/`). */
  label: string;
  /** Absolute path this crumb navigates to when clicked. */
  path: string;
}

/**
 * Split a filesystem path into cumulative breadcrumb segments.
 *
 * Handles POSIX paths (`/home/user`), Windows drive paths (`C:/Users`), and
 * WSL UNC paths (`//wsl$/Ubuntu/home`). Backslashes are normalized to forward
 * slashes first. Each returned crumb carries the absolute path it navigates to,
 * so the breadcrumb reuses the same navigate call as the folder rows.
 */
export function splitPathSegments(path: string): PathCrumb[] {
  if (!path) return [];
  // A folder whose path is not valid UTF-8 (#7842): each segment is shown
  // lossily and navigates by its bytes.
  const raw = rawCrumbs(path);
  if (raw) return raw;
  const norm = path.replace(/\\/g, "/");

  let rootPath: string;
  let rootLabel: string;
  let remainder: string;

  const uncMatch = norm.match(/^\/\/([^/]+)\/([^/]+)(\/.*)?$/);
  const driveMatch = norm.match(/^([A-Za-z]:)(\/.*)?$/);

  if (uncMatch) {
    const [, host, share, rest] = uncMatch;
    rootPath = `//${host}/${share}`;
    rootLabel = rootPath;
    remainder = rest ?? "";
  } else if (driveMatch) {
    const [, drive, rest] = driveMatch;
    rootPath = `${drive}/`;
    rootLabel = drive;
    remainder = rest ?? "";
  } else if (norm.startsWith("/")) {
    rootPath = "/";
    rootLabel = "/";
    remainder = norm;
  } else {
    // Relative or shell-relative (e.g. "~") — treat the whole thing as one crumb.
    return [{ label: norm, path: norm }];
  }

  const crumbs: PathCrumb[] = [{ label: rootLabel, path: rootPath }];
  let acc = rootPath === "/" ? "" : rootPath.replace(/\/$/, "");
  for (const seg of remainder.split("/").filter(Boolean)) {
    acc = `${acc}/${seg}`;
    crumbs.push({ label: seg, path: acc });
  }
  return crumbs;
}

/** Which breadcrumb segments a too-narrow path bar folds into its "…" (#5521). */
export interface CrumbCollapse {
  /** First hidden segment index (inclusive). */
  hiddenStart: number;
  /** End of the hidden range (exclusive); equal to `hiddenStart` when none is hidden. */
  hiddenEnd: number;
  /**
   * Set when the leaf's direct parent (index `hiddenEnd`) stays visible only
   * middle-truncated (#5624): the width, in CSS pixels, it may take.
   */
  parentWidth?: number;
  /**
   * Set when the leaf (current folder) is wider than the room it gets, so it
   * is cut (#6396): it is middle-truncated so its end stays visible, and it
   * carries the full path as its own tooltip.
   */
  leafCut?: true;
  /**
   * Set when the "…" is not rendered: the row has room for a whole leaf but
   * not for the "…" beside it (#8119), or is too narrow for the "…" beside a
   * minimum-width cut leaf (#6698). The leaf then takes the row, beside the
   * root only when it fits there (whole, or cut to its minimum, #7252). The
   * folded ancestors stay reachable through Up and the editor.
   */
  foldDropped?: true;
}

/** Narrowest a middle-truncated parent segment may get before it is folded instead. */
export const MIN_TRUNCATED_CRUMB_WIDTH = 64;

/** Inputs of {@link collapseCrumbs}, all widths in CSS pixels. */
export interface CollapseCrumbsInput {
  /** Width of the breadcrumb row, or `null` when unknown (no layout yet: show all). */
  available: number | null;
  /** Natural width of each segment, including its leading separator (all but the first). */
  widths: number[];
  /** Width of the "…" segment, including its separator. */
  ellipsisWidth: number;
  /** Narrowest a middle-truncated parent may get (default {@link MIN_TRUNCATED_CRUMB_WIDTH}). */
  minTruncatedWidth?: number;
}

/**
 * Decide which middle segments of a breadcrumb fold into one "…" so the path
 * fits its row (#5521). The leaf (the folder being shown) always stays, and
 * stays whole while anything else can give way (#8119): the root (drive /
 * share / filesystem) folds first, then the "…" itself (the root returns
 * beside a whole leaf when it fits there without the "…"), and only a leaf
 * wider than the row on its own is cut. With the leaf and the "…" placed, the root
 * stays when it fits, then as many of the leaf's nearest ancestors as fit.
 * When not even the leaf's direct parent fits in full but enough room is
 * left, the parent stays as a middle-truncated segment of that width (#5624)
 * instead of folding. A leaf too wide for the row on its own is cut
 * (`leafCut`, #6387): every ancestor folds, the "…" stays (#6698) and the root
 * stays beside both when it fits next to a {@link MIN_TRUNCATED_CRUMB_WIDTH}
 * leaf. Only a row too narrow for the "…" and that minimum leaf drops the "…"
 * (`foldDropped`); the root still stays then when it fits beside that minimum
 * leaf (#7252). The bar is always one line.
 */
export function collapseCrumbs({
  available,
  widths,
  ellipsisWidth,
  minTruncatedWidth = MIN_TRUNCATED_CRUMB_WIDTH,
}: CollapseCrumbsInput): CrumbCollapse {
  const n = widths.length;
  const none = { hiddenStart: 0, hiddenEnd: 0 };
  if (available === null) return none;
  // Floating-point noise in the measured widths must not collapse a path that
  // fits. Kept tiny: anything wider would overflow the row and cut the leaf.
  const slack = 0.05;
  const total = widths.reduce((sum, w) => sum + w, 0);
  if (total <= available + slack) return none;
  const room = available + slack;
  const leafFits = widths[n - 1] <= room;
  // Whether a segment of width `w` fits beside a minimum-width cut leaf.
  const fits = (w: number) => w + minTruncatedWidth <= room;
  if (n === 1) return none;
  if (n === 2) {
    // Nothing to fold: the root gives way before the leaf is cut (#8119);
    // beside a leaf too wide for the row it stays while a minimum leaf fits.
    if (leafFits) return { hiddenStart: 0, hiddenEnd: 1, foldDropped: true };
    return fits(widths[0])
      ? { ...none, leafCut: true }
      : { hiddenStart: 0, hiddenEnd: 1, leafCut: true, foldDropped: true };
  }

  let budget = room - ellipsisWidth - widths[n - 1];
  if (budget < 0) {
    // A leaf that fits the row on its own stays whole (#8119): the "…" gives
    // way. The root still stays when it fits beside the whole leaf, so a
    // narrow Windows pane keeps its drive (#7252). The folded ancestors stay
    // reachable through Up, Back and the path editor.
    if (leafFits) {
      const keepRoot = widths[0] + widths[n - 1] <= room;
      return { hiddenStart: keepRoot ? 1 : 0, hiddenEnd: n - 1, foldDropped: true };
    }
    // The leaf is wider than the row (#6387): fold every ancestor and cut the
    // leaf. The "…" stays (#6698): it is the only in-place way back to the
    // folded ancestors, so it outranks leaf width down to the leaf's legible
    // minimum. The root (drive / share / filesystem) stays when it fits
    // beside both.
    if (!fits(ellipsisWidth)) {
      // Too narrow even for "…" plus a minimum leaf: the "…" goes, and the
      // root (the drive) takes its place when it fits beside a minimum leaf
      // (#7252). Only below that does the leaf take the whole row.
      const keepRoot = fits(widths[0]);
      return { hiddenStart: keepRoot ? 1 : 0, hiddenEnd: n - 1, leafCut: true, foldDropped: true };
    }
    const showRoot = fits(widths[0] + ellipsisWidth);
    return { hiddenStart: showRoot ? 1 : 0, hiddenEnd: n - 1, leafCut: true };
  }
  const showRoot = widths[0] <= budget;
  if (showRoot) budget -= widths[0];
  let tailStart = n - 1;
  for (let i = n - 2; i >= 1; i--) {
    if (widths[i] > budget) break;
    budget -= widths[i];
    tailStart = i;
  }
  const hiddenStart = showRoot ? 1 : 0;
  const parent = n - 2;
  if (tailStart === n - 1 && parent >= 1 && parent >= hiddenStart) {
    // Nothing left to fold once the parent shows: the "…" frees its room.
    const room = Math.floor(budget + (parent === hiddenStart ? ellipsisWidth : 0));
    if (room >= minTruncatedWidth) {
      return { hiddenStart, hiddenEnd: parent, parentWidth: room };
    }
  }
  return { hiddenStart, hiddenEnd: tailStart };
}

/**
 * Narrowest file-browser width (CSS px) at which each data column and its
 * header show. Mirrors the `@container file-browser` queries in
 * `FileBrowser.css` (Size hides below 240 px, Modified below 320 px).
 */
export const SORT_COLUMN_MIN_WIDTH: Record<Exclude<FileSortKey, "name">, number> = {
  size: 240,
  modified: 320,
};

/** Inputs of {@link sortNeedsMenu}. */
export interface SortNeedsMenuInput {
  /** Content-box width of the file browser, or `null` before layout. */
  width: number | null;
  /** Which data columns the listing has (a column without data never renders). */
  columns: { modified: boolean; size: boolean };
  /** The active sort column. */
  sortKey: FileSortKey;
}

/**
 * Whether the "…" menu must offer "Sort by" (#5832): the column headers are the
 * one sort control, so the menu offers it only while a header that could sort
 * is hidden by the width, or the active sort's column is not shown at all (its
 * header cannot flip the direction). An unknown width shows every header.
 */
export function sortNeedsMenu({ width, columns, sortKey }: SortNeedsMenuInput): boolean {
  if (sortKey !== "name" && !columns[sortKey]) return true;
  if (width === null) return false;
  return (["modified", "size"] as const).some(
    (key) => columns[key] && width < SORT_COLUMN_MIN_WIDTH[key]
  );
}

/**
 * Sort file entries for display. Directories are always grouped before files
 * (regardless of direction); the chosen key and direction order entries within
 * each group, with a name tiebreaker for stable results.
 */
export function sortEntries(
  entries: FileEntry[],
  key: FileSortKey,
  direction: SortDirection
): FileEntry[] {
  const factor = direction === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    let cmp = 0;
    if (key === "size") {
      cmp = a.size - b.size;
    } else if (key === "modified") {
      cmp = new Date(a.modified).getTime() - new Date(b.modified).getTime();
    } else {
      cmp = compareNames(a.name, b.name);
    }
    if (cmp === 0) cmp = compareNames(a.name, b.name);
    return cmp * factor;
  });
}

/** The sort a file list uses when the user never chose one: name, ascending. */
export const DEFAULT_FILE_SORT: FileListSort = { key: "name", dir: "asc" };

const FILE_SORT_KEYS: readonly FileSortKey[] = ["name", "size", "modified"];
const SORT_DIRECTIONS: readonly SortDirection[] = ["asc", "desc"];

/**
 * The effective sort from a persisted one (`layout.fileBrowserSort` or
 * `layout.transferSort`, #10180): unset or unreadable means
 * {@link DEFAULT_FILE_SORT}.
 */
export function resolveFileSort(saved: FileListSort | undefined | null): FileListSort {
  if (saved && FILE_SORT_KEYS.includes(saved.key) && SORT_DIRECTIONS.includes(saved.dir)) {
    return { key: saved.key, dir: saved.dir };
  }
  return DEFAULT_FILE_SORT;
}

/**
 * The sort after a click on column `key`'s header: re-clicking the active
 * column flips its direction, another column starts ascending.
 */
export function nextFileSort(
  prev: { key: FileSortKey; dir: SortDirection },
  key: FileSortKey
): { key: FileSortKey; dir: SortDirection } {
  if (prev.key === key) return { key, dir: prev.dir === "asc" ? "desc" : "asc" };
  return { key, dir: "asc" };
}

/**
 * Filter entries to those whose name contains `query`, case- and
 * diacritic-insensitively, through the shared {@link textFieldsMatchQuery} (#4582).
 */
export function filterEntries(entries: FileEntry[], query: string): FileEntry[] {
  const q = query.trim();
  if (!q) return entries;
  return entries.filter((e) => textFieldsMatchQuery([e.name], q));
}

/**
 * Whether `entry` is a hidden entry: its name starts with a `.` (POSIX
 * dotfiles, on every backend), or the backend flagged it `hidden` from the
 * Windows hidden attribute (`NTUSER.DAT`, `AppData`, `desktop.ini`, #7185).
 * Backends that do not set the flag (agents, remote hosts) fall back to the
 * name rule alone.
 */
export function isHiddenEntry(entry: FileEntry): boolean {
  return entry.hidden === true || entry.name.startsWith(".");
}

/**
 * Whether file lists show hidden entries when the user never chose (#7145).
 * termiHub is an expert tool and people open `.ssh`, `.config` and the like
 * on purpose, so hidden entries are shown and only dimmed.
 */
export const DEFAULT_SHOW_HIDDEN_FILES = true;

/**
 * The effective "Show hidden files" setting from the persisted
 * `layout.showHiddenFiles`: unset means {@link DEFAULT_SHOW_HIDDEN_FILES}
 * (shown), and an explicitly saved `false` still hides them (#7145).
 */
export function resolveShowHiddenFiles(saved: boolean | undefined | null): boolean {
  return saved ?? DEFAULT_SHOW_HIDDEN_FILES;
}

/**
 * Filter out hidden entries (see {@link isHiddenEntry}) unless `showHidden` is
 * true. Callers resolve `showHidden` with {@link resolveShowHiddenFiles}, so it
 * is true unless the user switched "Show hidden files" off.
 */
export function filterHiddenEntries(entries: FileEntry[], showHidden: boolean): FileEntry[] {
  if (showHidden) return entries;
  return entries.filter((e) => !isHiddenEntry(e));
}

/**
 * Find the index of the next entry whose label starts with `buffer`
 * (case-insensitive), searching circularly from `currentIndex`.
 *
 * Generic over the entry type: `getLabel` extracts the string to match against
 * (a file's name, a tree node's label, …), so the same type-ahead logic drives
 * any list view.
 *
 * When `advance` is true the search starts just after `currentIndex` (used for
 * repeated single-key presses that step through matches); when false it starts
 * at `currentIndex` (used while a multi-key type-ahead buffer is still growing).
 * Returns -1 when the buffer is empty or nothing matches.
 */
export function findTypeAheadIndex<T>(
  entries: T[],
  getLabel: (entry: T) => string,
  buffer: string,
  currentIndex: number,
  advance: boolean
): number {
  if (!buffer || entries.length === 0) return -1;
  const needle = buffer.toLowerCase();
  const n = entries.length;
  // `currentIndex` (the roving active index) is always >= 0, so `start` is too.
  const start = advance ? currentIndex + 1 : currentIndex;
  for (let i = 0; i < n; i++) {
    const idx = (start + i) % n;
    if (getLabel(entries[idx]).toLowerCase().startsWith(needle)) return idx;
  }
  return -1;
}

/** How long (ms) a type-ahead buffer stays "hot" before the next keystroke resets it. */
export const TYPE_AHEAD_RESET_MS = 700;

/** A list's type-ahead buffer and when its last key was typed. */
export interface TypeAheadState {
  buffer: string;
  ts: number;
}

/**
 * Add `key` to a type-ahead buffer typed at `now`, starting a fresh buffer when
 * the last key is older than {@link TYPE_AHEAD_RESET_MS}. Mutates and returns
 * the new buffer, for {@link findTypeAheadIndex}.
 */
export function typeAheadAppend(state: TypeAheadState, key: string, now: number): string {
  const fresh = now - state.ts > TYPE_AHEAD_RESET_MS;
  state.buffer = fresh ? key : state.buffer + key;
  state.ts = now;
  return state.buffer;
}

/** Whether a type-ahead buffer is still being typed at `now` (Space then joins it). */
export function typeAheadActive(state: TypeAheadState, now: number): boolean {
  return state.buffer !== "" && now - state.ts <= TYPE_AHEAD_RESET_MS;
}

/**
 * A clipboard or delete action the file list answers to from the keyboard
 * (#6642). `deletePermanently` skips the Trash (#8802).
 */
export type FileListEditKey = "copy" | "cut" | "paste" | "delete" | "deletePermanently";

/** The key fields {@link fileListEditKey} reads, so it works on DOM and React events. */
export interface FileListKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/**
 * Which edit action a keydown in the file list asks for, or `null` (#6642).
 *
 * - Ctrl/Cmd+C, X, V: copy, cut, paste — no Shift or Alt, so Ctrl+Shift+C and
 *   friends stay free.
 * - Delete, or Ctrl/Cmd+Backspace (the macOS Finder key): delete. A plain
 *   Backspace is not a delete; it goes up one folder.
 * - Shift+Delete, or Ctrl/Cmd+Alt+Backspace (Finder's "Delete Immediately"):
 *   delete permanently, skipping the Trash (#8802).
 *
 * The keys mirror the `fileList` entries in `services/localKeys.ts`.
 */
export function fileListEditKey(e: FileListKeyEvent): FileListEditKey | null {
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === "Delete" && !mod && !e.altKey) return e.shiftKey ? "deletePermanently" : "delete";
  if (e.altKey) {
    return mod && !e.shiftKey && e.key === "Backspace" ? "deletePermanently" : null;
  }
  if (!mod || e.shiftKey) return null;
  if (e.key === "Backspace") return "delete";
  switch (e.key.toLowerCase()) {
    case "c":
      return "copy";
    case "x":
      return "cut";
    case "v":
      return "paste";
    default:
      return null;
  }
}

/**
 * Collapse `.` and `..` segments in a POSIX path, preserving a leading `/`.
 * `..` past the root is clamped at the root.
 */
function normalizePosixPath(path: string): string {
  const absolute = path.startsWith("/");
  const out: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!absolute) out.push("..");
    } else {
      out.push(seg);
    }
  }
  const joined = out.join("/");
  return absolute ? `/${joined}` : joined || ".";
}

/**
 * Resolve the path a symlink entry should navigate to when followed.
 *
 * Absolute targets are used as-is (normalized); relative targets resolve
 * against the link's own parent directory. When the backend reported no target
 * (e.g. FTP MLSD `type=link`), the link's own path is returned so the server
 * resolves it on the listing request.
 */
export function resolveSymlinkTarget(entry: FileEntry): string {
  const target = entry.symlinkTarget;
  if (!target) return entry.path;
  const isAbsolute = target.startsWith("/") || /^[A-Za-z]:/.test(target);
  if (isAbsolute) return normalizePosixPath(target);
  const parent = parentDir(entry.path);
  // In a folder whose path is not valid UTF-8 the target joins its bytes (#7842).
  if (isRawAddress(parent)) return joinPath(parent, target);
  return normalizePosixPath(`${parent}/${target}`);
}

/** How many folders a browser's Back list keeps (#7101). */
export const NAV_HISTORY_LIMIT = 50;

/**
 * The Back/Forward history of one file browser or transfer pane (#7101): the
 * folders left behind (most recent last) and the folders Back stepped away
 * from (most recent last). It lives in memory only, per browser and session.
 */
export interface NavHistory {
  back: readonly string[];
  forward: readonly string[];
}

/** A history with nowhere to go. */
export const EMPTY_NAV_HISTORY: NavHistory = Object.freeze({
  back: Object.freeze([]) as readonly string[],
  forward: Object.freeze([]) as readonly string[],
});

/**
 * Record that the user left `from` for `to` (a folder row, a breadcrumb, the
 * path bar, a bookmark, Up). `from` joins the Back list (bounded by
 * {@link NAV_HISTORY_LIMIT}) and the Forward list is cleared, like a browser.
 * Staying put (`from === to`) or leaving an unknown folder changes nothing.
 * Pass `to` as `null` when the target is not known up front: the move then
 * always counts.
 */
export function pushNavHistory(history: NavHistory, from: string, to: string | null): NavHistory {
  if (!from || from === to) return history;
  const back =
    history.back[history.back.length - 1] === from ? history.back : [...history.back, from];
  return {
    back: back.length > NAV_HISTORY_LIMIT ? back.slice(back.length - NAV_HISTORY_LIMIT) : back,
    forward: [],
  };
}

/**
 * The folder Back (or Forward) would open from `current`, or `null` when
 * there is none. Entries equal to `current` are skipped: a navigation that
 * failed, or a terminal-follow that landed on a remembered folder, must not
 * make the button a no-op.
 */
export function navHistoryTarget(
  history: NavHistory,
  current: string,
  direction: "back" | "forward"
): string | null {
  const list = direction === "back" ? history.back : history.forward;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i] !== current) return list[i];
  }
  return null;
}

/**
 * Step Back or Forward from `current`: the folder to open and the history
 * after the step (`current` moves onto the opposite list), or `null` when
 * there is nowhere to go.
 */
export function stepNavHistory(
  history: NavHistory,
  current: string,
  direction: "back" | "forward"
): { target: string; history: NavHistory } | null {
  const from = direction === "back" ? [...history.back] : [...history.forward];
  const to = direction === "back" ? [...history.forward] : [...history.back];
  let target: string | undefined;
  while (from.length > 0) {
    const candidate = from.pop()!;
    if (candidate !== current) {
      target = candidate;
      break;
    }
  }
  if (target === undefined) return null;
  if (current && to[to.length - 1] !== current) to.push(current);
  const bounded = to.length > NAV_HISTORY_LIMIT ? to.slice(to.length - NAV_HISTORY_LIMIT) : to;
  return {
    target,
    history:
      direction === "back" ? { back: from, forward: bounded } : { back: bounded, forward: from },
  };
}

/** The name a Back/Forward tooltip gives a folder: its last path segment. */
export function navHistoryFolderName(path: string): string {
  const crumbs = splitPathSegments(path);
  return crumbs.length > 0 ? crumbs[crumbs.length - 1].label : path;
}

/**
 * The tooltip and accessible name of a Back or Forward button (#7101): it
 * names the folder it opens ("Back to config"), or says there is none.
 */
export function navHistoryLabel(direction: "back" | "forward", target: string | null): string {
  const verb = direction === "back" ? "Back" : "Forward";
  if (target === null) {
    return direction === "back" ? "Back (no previous folder)" : "Forward (no next folder)";
  }
  return `${verb} to ${navHistoryFolderName(target)}`;
}
