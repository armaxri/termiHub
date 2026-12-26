/**
 * File paths in terminal output (#8834, #8872).
 *
 * Compiler and test output (`src/main.rs:42:7`, `app/src/foo.ts(12,5)`),
 * `grep -n` hits and stack traces name files. In a local, WSL, SSH or agent
 * tab such a path becomes a link: Cmd+click (macOS) or Ctrl+click opens the
 * file in termiHub's own editor at that line and column, and a folder in the
 * file browser. A path never goes to the OS opener
 * ({@link import("@/utils/safeOpenExternal").safeOpenExternal} allows only
 * http, https and mailto).
 *
 * Output is never scanned eagerly. xterm asks the link provider for the one
 * row under the pointer; only then are that row's path-like tokens resolved
 * against the tab's tracked working directory (OSC 7 / OSC 9;9) and checked
 * with a cached, throttled stat. Only a path that names an existing file or
 * folder is underlined.
 *
 * An SSH or agent tab's paths live on the remote host (#8872). They resolve
 * against the cwd the remote shell reports in OSC 7 (only absolute paths are
 * links while it reports none) and are checked and opened through that
 * session's own file access, the one its file browser uses.
 *
 * OSC 8 `file://` hyperlinks (`ls --hyperlink`, `rg --hyperlink-format`,
 * `delta`) open the same way when they name a file on the tab's machine: no
 * host, `localhost` or the host its shell reports in OSC 7. A `file://` link
 * from another host stays plain text.
 *
 * A Windows remote host (#8975) names its files `C:/…`: its drive paths, Git
 * Bash's `/c/…` and paths relative to a `C:/…` cwd open there in that form.
 */

import type { IBufferLine, ILink, ILinkProvider, Terminal as XTerm } from "@xterm/xterm";
import type { ConnectionConfig } from "@/types/terminal";
import { useAppStore } from "@/store/appStore";
import { getHomeDir } from "@/services/api";
import { fireAndForget } from "@/utils/frontendLog";
import { isWindows } from "@/utils/platform";
import { getWslDistroName } from "@/utils/shell-detection";
import { statPathKind } from "./terminalPathStat";
import {
  findPathCandidates,
  resolveTerminalPath,
  toPosition,
  type PathCandidate,
  type PathLinkContext,
  type TerminalFileTarget,
} from "./terminalPathMatch";

import { isLocalConnectionConfig, isWslConnectionConfig } from "@/utils/typedConnectionConfig";

export { clearPathStatCache, statPathKind } from "./terminalPathStat";
export {
  formatFileTarget,
  openTerminalFileTarget,
  revealTerminalFileTarget,
} from "./terminalPathOpen";

/** The WSL distribution of a local/WSL tab config, or `null` for a plain local shell. */
function wslDistroOf(config: ConnectionConfig): string | null {
  if (isWslConnectionConfig(config)) return config.config.distribution ?? null;
  if (isLocalConnectionConfig(config)) {
    const shell = config.config.shell ?? config.config.shellType ?? null;
    return shell ? getWslDistroName(shell) : null;
  }
  return null;
}

/** Whether paths in a tab of `config` are on this machine: local and WSL tabs (#8834). */
function isLocalPathTab(config: ConnectionConfig): boolean {
  return isLocalConnectionConfig(config) || isWslConnectionConfig(config);
}

/**
 * Connection types whose shell paths live on a remote host reachable through
 * the session's own file access (#8872): SSH (SFTP-backed) and agent sessions.
 */
const REMOTE_PATH_TYPES: ReadonlySet<string> = new Set(["ssh", "remote-session"]);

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

/**
 * The path-link context of tab `tabId` with connection `config` and live
 * session `sessionId`, or `null` when its paths cannot be opened. An SSH or
 * agent tab needs its session: its paths are read through it (#8872).
 */
export function pathLinkContextFor(
  tabId: string,
  config: ConnectionConfig | null | undefined,
  sessionId?: string | null
): PathLinkContext | null {
  if (!config) return null;
  const cwd = useAppStore.getState().tabCwds[tabId] ?? null;
  if (REMOTE_PATH_TYPES.has(config.type)) {
    if (!sessionId) return null;
    const session = { sessionId, connectionType: config.type };
    return { flavor: "remote", cwd, home: null, session, tabId };
  }
  if (!isLocalPathTab(config)) return null;
  const distro = wslDistroOf(config);
  if (distro) return { flavor: "wsl", cwd, home: null, distro, tabId };
  return { flavor: isWindows() ? "windows" : "posix", cwd, home: cachedHomeDir(), tabId };
}

/** The parts of a target that come from the tab: its session and its id. */
function targetOrigin(ctx: PathLinkContext): Pick<TerminalFileTarget, "session" | "tabId"> {
  return {
    ...(ctx.session ? { session: ctx.session } : {}),
    ...(ctx.tabId !== undefined ? { tabId: ctx.tabId } : {}),
  };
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
 * Whether a `file://` link from `host` names the machine of tab `tabId`'s
 * shell: no host, `localhost`, or the host the tab's own shell reports in
 * OSC 7. In an SSH or agent tab that machine is the remote host (#8872).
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
    // file:///C:/x on Windows: this machine, or a Windows remote host (#8975).
    if (ctx.flavor === "posix") path = null;
    else if (ctx.flavor === "remote") path = resolveTerminalPath(pathname.slice(1), ctx);
    else path = pathname.slice(1).replace(/\//g, "\\");
  } else {
    path = resolveTerminalPath(pathname, {
      ...ctx,
      flavor: ctx.flavor === "windows" ? "posix" : ctx.flavor,
    });
    if (ctx.flavor === "windows") path = null; // a POSIX path from a Windows shell is not local
  }
  if (!path) return null;
  return {
    path,
    ...(line !== undefined ? { line } : {}),
    ...(col !== undefined ? { col } : {}),
    ...targetOrigin(ctx),
  };
}

/**
 * Whether the OSC 8 link `uri` may become a link in tab `tabId`: http(s) as
 * before (#7759), and a `file://` link naming the tab's machine in a tab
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
 * confirms as existing files or folders become links: through the tab's
 * session for an SSH or agent tab (#8872).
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
        Promise.all(resolved.map(({ path }) => statPathKind(path, ctx.session))).then((kinds) => {
          const links: ILink[] = [];
          resolved.forEach(({ c, path }, i) => {
            const kind = kinds[i];
            if (kind !== "file" && kind !== "dir") return;
            const startCell = logical.cells[c.start];
            const endCell = logical.cells[c.end - 1];
            const text = logical.text.slice(c.start, c.end);
            const target: TerminalFileTarget = {
              path,
              ...(c.line !== undefined ? { line: c.line } : {}),
              ...(c.col !== undefined ? { col: c.col } : {}),
              kind,
              ...targetOrigin(ctx),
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
