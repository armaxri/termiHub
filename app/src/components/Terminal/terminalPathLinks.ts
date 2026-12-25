/**
 * File paths in terminal output (#8834).
 *
 * Compiler and test output (`src/main.rs:42:7`, `app/src/foo.ts(12,5)`),
 * `grep -n` hits and stack traces name files. In a local or WSL tab such a
 * path becomes a link: Cmd+click (macOS) or Ctrl+click opens the file in
 * termiHub's own editor at that line and column. A path never goes to the OS
 * opener ({@link import("@/utils/safeOpenExternal").safeOpenExternal} allows
 * only http, https and mailto).
 *
 * Output is never scanned eagerly. xterm asks the link provider for the one
 * row under the pointer; only then are that row's path-like tokens resolved
 * against the tab's tracked working directory (OSC 7 / OSC 9;9) and checked
 * with a cached, throttled local stat. Only a path that names an existing
 * file is underlined.
 *
 * OSC 8 `file://` hyperlinks (`ls --hyperlink`, `rg --hyperlink-format`,
 * `delta`) open the same way when they name a file on this machine. A
 * `file://` link from another host stays plain text. SSH and agent tabs are
 * out of scope: their paths live on the remote host.
 */

import type { IBufferLine, ILink, ILinkProvider, Terminal as XTerm } from "@xterm/xterm";
import type { ConnectionConfig } from "@/types/terminal";
import { useAppStore } from "@/store/appStore";
import { getHomeDir, localStat } from "@/services/api";
import { toast } from "@/components/ui";
import { fireAndForget, frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { isWindows } from "@/utils/platform";
import { clock } from "@/utils/clock";
import { getWslDistroName } from "@/utils/shell-detection";
import {
  findPathCandidates,
  resolveTerminalPath,
  toPosition,
  type PathCandidate,
  type PathLinkContext,
  type TerminalFileTarget,
} from "./terminalPathMatch";

import { isLocalConnectionConfig, isWslConnectionConfig } from "@/utils/typedConnectionConfig";
import { requestEditorReveal } from "@/components/FileEditor/editorReveal";

/** The WSL distribution of a local/WSL tab config, or `null` for a plain local shell. */
function wslDistroOf(config: ConnectionConfig): string | null {
  if (isWslConnectionConfig(config)) return config.config.distribution ?? null;
  if (isLocalConnectionConfig(config)) {
    const shell = config.config.shell ?? config.config.shellType ?? null;
    return shell ? getWslDistroName(shell) : null;
  }
  return null;
}

/** Whether paths in a tab of `config` can be opened: local and WSL tabs only (#8834). */
function supportsPathLinks(config: ConnectionConfig | null | undefined): boolean {
  return isLocalConnectionConfig(config) || isWslConnectionConfig(config);
}

let homeDir: string | null = null;
let homeDirLoading = false;

/** The cached home directory; the first call starts loading it. */
function cachedHomeDir(): string | null {
  if (homeDir === null && !homeDirLoading) {
    homeDirLoading = true;
    Promise.resolve()
      .then(() => getHomeDir())
      .then((home) => {
        homeDir = home;
      })
      .catch(() => {
        homeDirLoading = false;
      });
  }
  return homeDir;
}

/** The path-link context of tab `tabId` with connection `config`, or `null` when it has none. */
export function pathLinkContextFor(
  tabId: string,
  config: ConnectionConfig | null | undefined
): PathLinkContext | null {
  if (!config || !supportsPathLinks(config)) return null;
  const cwd = useAppStore.getState().tabCwds[tabId] ?? null;
  const distro = wslDistroOf(config);
  if (distro) return { flavor: "wsl", cwd, home: null, distro };
  return { flavor: isWindows() ? "windows" : "posix", cwd, home: cachedHomeDir() };
}

// --- Existence checks: lazy, cached, throttled ------------------------------

/** What a stat said about a path. */
type PathKind = "file" | "dir" | "missing";

interface CacheEntry {
  kind: PathKind;
  at: number;
}

/** How long a stat result is trusted. */
const PATH_CACHE_TTL_MS = 10_000;
/** How many paths the cache keeps. */
const PATH_CACHE_MAX = 512;
/** How many stats run at once; the rest wait their turn. */
const MAX_CONCURRENT_STATS = 4;

const statCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<PathKind>>();
const waiting: (() => void)[] = [];
let running = 0;

function runThrottled<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      task()
        .then(resolve, reject)
        .finally(() => {
          running--;
          waiting.shift()?.();
        });
    };
    if (running < MAX_CONCURRENT_STATS) start();
    else waiting.push(start);
  });
}

/** Forget every cached stat (tests). */
export function clearPathStatCache(): void {
  statCache.clear();
  inFlight.clear();
}

/**
 * Whether `path` is a file, a folder or missing on this machine. Results are
 * cached for {@link PATH_CACHE_TTL_MS}, a check already running is shared,
 * and at most {@link MAX_CONCURRENT_STATS} run at once.
 */
export function statPathKind(path: string): Promise<PathKind> {
  const now = clock.now();
  const cached = statCache.get(path);
  if (cached && now - cached.at < PATH_CACHE_TTL_MS) return Promise.resolve(cached.kind);
  const running = inFlight.get(path);
  if (running) return running;
  const check = runThrottled(() => localStat(path))
    .then((entry): PathKind => (entry.isDirectory ? "dir" : "file"))
    .catch((err: unknown): PathKind => {
      // A path that does not exist is the common case: no link, no noise.
      frontendLog("terminal_path_links", `no file at ${path}: ${errorMessage(err)}`);
      return "missing";
    })
    .then((kind) => {
      statCache.delete(path);
      statCache.set(path, { kind, at: clock.now() });
      if (statCache.size > PATH_CACHE_MAX) {
        const oldest = statCache.keys().next().value;
        if (oldest !== undefined) statCache.delete(oldest);
      }
      inFlight.delete(path);
      return kind;
    });
  inFlight.set(path, check);
  return check;
}

// --- Opening ------------------------------------------------------------------

/** `path:line:col` as shown in a tooltip and copied by Copy path's caller. */
export function formatFileTarget(target: TerminalFileTarget): string {
  if (target.line === undefined) return target.path;
  return target.col === undefined
    ? `${target.path}:${target.line}`
    : `${target.path}:${target.line}:${target.col}`;
}

/**
 * Open `target` in termiHub's editor at its line and column. The file is
 * checked first: a missing file or a folder says so instead of opening an
 * empty editor. Resolves `true` when an editor tab was opened.
 */
export async function openTerminalFileTarget(target: TerminalFileTarget): Promise<boolean> {
  const kind = await statPathKind(target.path);
  if (kind === "missing") {
    toast.failure({ title: "Couldn't open the file", reason: `${target.path} doesn't exist` });
    return false;
  }
  if (kind === "dir") {
    toast.failure({ title: "Couldn't open the file", reason: `${target.path} is a folder` });
    return false;
  }
  if (target.line !== undefined) {
    requestEditorReveal(target.path, { line: target.line, col: target.col });
  }
  useAppStore.getState().openEditorTab(target.path, false);
  return true;
}

// --- OSC 8 file:// links ------------------------------------------------------

/** The host each tab's shell last reported in OSC 7 (`file://<host>/cwd`). */
const tabHosts = new Map<string, string>();

/** Remember the host of tab `tabId`'s OSC 7 report (`file://host/path`). */
export function rememberTabHost(tabId: string, osc7Data: string): void {
  try {
    const url = new URL(osc7Data);
    if (url.protocol === "file:" && url.hostname) tabHosts.set(tabId, url.hostname.toLowerCase());
  } catch {
    // A malformed report is ignored like the cwd is.
  }
}

/** Forget tab `tabId`'s host (when its terminal goes). */
export function forgetTabHost(tabId: string): void {
  tabHosts.delete(tabId);
}

/**
 * Whether a `file://` link from `host` names this machine for tab `tabId`:
 * no host, `localhost`, or the host the tab's own shell reports in OSC 7.
 */
export function isLocalFileHost(tabId: string, host: string): boolean {
  const h = host.toLowerCase();
  return h === "" || h === "localhost" || h === tabHosts.get(tabId);
}

/**
 * The file an OSC 8 `file://` link names in a tab described by `ctx`, or
 * `null` when the link is not a file link, comes from another host, or does
 * not resolve. A `#L12` / `:12:5` tail is read as the position.
 */
export function fileTargetFromUri(
  uri: string,
  tabId: string,
  ctx: PathLinkContext | null
): TerminalFileTarget | null {
  if (!ctx) return null;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== "file:" || !isLocalFileHost(tabId, url.hostname)) return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  let line: number | undefined;
  let col: number | undefined;
  const hash = /^#L?(\d+)(?:[:,C](\d+))?$/i.exec(url.hash);
  if (hash) {
    line = toPosition(hash[1]);
    col = toPosition(hash[2]);
  }
  let path: string | null;
  if (/^\/[A-Za-z]:\//.test(pathname)) {
    // file:///C:/x on Windows.
    path = ctx.flavor === "posix" ? null : pathname.slice(1).replace(/\//g, "\\");
  } else {
    path = resolveTerminalPath(pathname, {
      ...ctx,
      flavor: ctx.flavor === "windows" ? "posix" : ctx.flavor,
    });
    if (ctx.flavor === "windows") path = null; // a POSIX path from a Windows shell is not local
  }
  if (!path) return null;
  return { path, ...(line !== undefined ? { line } : {}), ...(col !== undefined ? { col } : {}) };
}

/**
 * Whether the OSC 8 link `uri` may become a link in tab `tabId`: http(s) as
 * before (#7759), and a `file://` link naming this machine in a tab
 * whose paths can be opened. Anything else stays plain text.
 */
export function osc8LinkAllowed(uri: string, tabId: string, ctx: PathLinkContext | null): boolean {
  const scheme = /^([A-Za-z][\w+.-]*):/.exec(uri)?.[1]?.toLowerCase();
  if (scheme === "http" || scheme === "https") return true;
  if (scheme === "file") return fileTargetFromUri(uri, tabId, ctx) !== null;
  return false;
}

// --- The link provider --------------------------------------------------------

/** One logical (unwrapped) line: its text and, per text index, the cell it sits in. */
interface LogicalLine {
  text: string;
  /** 1-based `{x, y}` buffer cell of each code unit of `text`. */
  cells: { x: number; y: number }[];
}

function appendRow(line: IBufferLine, y: number, cols: number, into: LogicalLine): void {
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x);
    if (!cell) break;
    if (cell.getWidth() === 0) continue; // the right half of a wide character
    const chars = cell.getChars() || " ";
    for (let i = 0; i < chars.length; i++) into.cells.push({ x: x + 1, y });
    into.text += chars;
  }
}

/** The logical line holding buffer row `y` (1-based), joining wrapped rows. */
function readLogicalLine(term: XTerm, y: number): LogicalLine | null {
  const buffer = term.buffer.active;
  let first = y - 1;
  while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
  let last = y - 1;
  while (buffer.getLine(last + 1)?.isWrapped) last++;
  const out: LogicalLine = { text: "", cells: [] };
  for (let row = first; row <= last; row++) {
    const line = buffer.getLine(row);
    if (!line) return null;
    appendRow(line, row + 1, term.cols, out);
  }
  return out;
}

/** What the link provider does with a file link: hover and activation hooks. */
export interface PathLinkCallbacks {
  /** Cmd/Ctrl+click (the caller checks the modifier). */
  activate: (event: MouseEvent, target: TerminalFileTarget, text: string) => void;
  hover?: (event: MouseEvent, target: TerminalFileTarget, text: string) => void;
  leave?: () => void;
}

/**
 * The xterm link provider for file paths in `term`. `getContext` names the
 * tab's path context at the time of the hover (`null` for a tab whose paths
 * cannot be opened). Only the hovered row is read, and only paths a stat
 * confirms as existing files become links.
 */
export function createPathLinkProvider(
  term: XTerm,
  getContext: () => PathLinkContext | null,
  callbacks: PathLinkCallbacks
): ILinkProvider {
  return {
    provideLinks(y, callback) {
      const ctx = getContext();
      if (!ctx) {
        callback(undefined);
        return;
      }
      const logical = readLogicalLine(term, y);
      if (!logical) {
        callback(undefined);
        return;
      }
      const resolved = findPathCandidates(logical.text)
        .map((c) => ({ c, path: resolveTerminalPath(c.path, ctx) }))
        .filter((r): r is { c: PathCandidate; path: string } => r.path !== null)
        // Only the candidates touching the hovered row.
        .filter(({ c }) => {
          const a = logical.cells[c.start];
          const b = logical.cells[c.end - 1];
          return a !== undefined && b !== undefined && a.y <= y && b.y >= y;
        });
      if (resolved.length === 0) {
        callback(undefined);
        return;
      }
      fireAndForget(
        Promise.all(resolved.map(({ path }) => statPathKind(path))).then((kinds) => {
          const links: ILink[] = [];
          resolved.forEach(({ c, path }, i) => {
            if (kinds[i] !== "file") return;
            const startCell = logical.cells[c.start];
            const endCell = logical.cells[c.end - 1];
            const text = logical.text.slice(c.start, c.end);
            const target: TerminalFileTarget = {
              path,
              ...(c.line !== undefined ? { line: c.line } : {}),
              ...(c.col !== undefined ? { col: c.col } : {}),
            };
            links.push({
              range: { start: startCell, end: endCell },
              text,
              decorations: { pointerCursor: true, underline: true },
              activate: (event) => callbacks.activate(event, target, text),
              hover: (event) => callbacks.hover?.(event, target, text),
              leave: () => callbacks.leave?.(),
            });
          });
          callback(links.length > 0 ? links : undefined);
        }),
        "check terminal path links"
      );
    },
  };
}
