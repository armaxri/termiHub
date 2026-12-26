/**
 * Finding and resolving file paths in terminal output (#8834): the matcher
 * for path-like tokens with their `:line:col` / `(line,col)` / `, line N`
 * positions, and the resolution of a printed path against a tab's working
 * directory. Pure functions; the link provider lives in `terminalPathLinks.ts`.
 */

import type { EditorSessionRef } from "@/types/terminal";
import { wslToWindowsPath } from "@/utils/shell-detection";

/** A path-like token found in a line of terminal output. */
export interface PathCandidate {
  /** The path as printed, without the line/column suffix. */
  path: string;
  /** 1-based line from a `:12`, `(12,5)` or `, line 12` suffix. */
  line?: number;
  /** 1-based column from a `:12:5` or `(12,5)` suffix. */
  col?: number;
  /** Index in the line text where the link starts (the path). */
  start: number;
  /** Index just past the link's end (the suffix included). */
  end: number;
}

/**
 * A file or folder a terminal link opens: an absolute path plus an optional
 * position. A local or WSL tab's path is on this machine; an SSH or agent
 * tab's path is on the remote host and opens through {@link session} (#8872).
 */
export interface TerminalFileTarget {
  /**
   * Absolute path: on this machine (a `//wsl$/<distro>/…` share for a WSL
   * file), or on the remote host when {@link session} is set.
   */
  path: string;
  line?: number;
  col?: number;
  /** What a stat found when the link was made; unset when not checked yet. */
  kind?: "file" | "dir";
  /** The remote session whose file access reads the path (SSH and agent tabs, #8872). */
  session?: EditorSessionRef;
  /** The terminal tab the link came from; a folder reveal is tied to it. */
  tabId?: string;
}

/** Characters a path segment may hold. Spaces are not: an unquoted path ends at one. */
const SEGMENT = String.raw`[\w.@+~$%#=-]+`;
/** A path token: optional root (`C:\`, `\\`, `~/`, `./`, `../`, `/`), then segments. */
const PATH_RE = new RegExp(
  String.raw`(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/]|[\\/])?(?:${SEGMENT}[\\/])*${SEGMENT}`,
  "g"
);
/** A `:line[:col]` or `(line[,col])` suffix right after the path. */
const POSITION_RE = /^(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s?(\d+))?\))/;
/** Python's `File "x.py", line 12`. */
const PY_LINE_RE = /^", line (\d+)/;
/** A character that, right before a token, means it is not the start of a path (a URL, `user@host:`…). */
const BAD_PRECEDING = /[\w.\\/:~@#$%=+-]/;
/** The most candidates looked at on one row: keeps a noisy row from firing many stats. */
const MAX_CANDIDATES_PER_ROW = 8;

/** A positive 1-based position from `raw`, or `undefined`. */
export function toPosition(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * The path-like tokens in `text`, with their `:line:col` / `(line,col)` /
 * `, line N` positions. A token needs a separator or a file extension and at
 * least one letter, so plain words, numbers and times are skipped. Trailing
 * sentence dots are trimmed, and quotes, parentheses and brackets around a
 * path are not part of it. A URL (`https://…`) or `user@host:/path` is not a
 * path. At most {@link MAX_CANDIDATES_PER_ROW} tokens are returned.
 */
export function findPathCandidates(text: string): PathCandidate[] {
  const out: PathCandidate[] = [];
  PATH_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PATH_RE.exec(text)) !== null && out.length < MAX_CANDIDATES_PER_ROW) {
    let token = m[0];
    const start = m.index;
    const before = start > 0 ? text[start - 1] : "";
    if (before && BAD_PRECEDING.test(before)) continue;
    // A scheme: `https://…` would match from `https`.
    if (
      text.startsWith("://", start + token.length) ||
      text.startsWith(":\\\\", start + token.length)
    )
      continue;
    // Trailing sentence punctuation is not part of the path.
    while (token.length > 1 && /[.\-=]$/.test(token)) token = token.slice(0, -1);
    if (!/[A-Za-z]/.test(token)) continue;
    const hasSeparator = /[\\/]/.test(token);
    const hasExtension = /\.[A-Za-z0-9]{1,10}$/.test(token);
    if (!hasSeparator && !hasExtension) continue;
    let end = start + token.length;
    let line: number | undefined;
    let col: number | undefined;
    const rest = text.slice(end);
    const pos = POSITION_RE.exec(rest);
    if (pos) {
      line = toPosition(pos[1] ?? pos[3]);
      col = toPosition(pos[2] ?? pos[4]);
      if (line !== undefined) end += pos[0].length;
    } else if (before === '"') {
      const py = PY_LINE_RE.exec(rest);
      if (py) line = toPosition(py[1]);
    }
    out.push({
      path: token,
      start,
      end,
      ...(line !== undefined ? { line } : {}),
      ...(col !== undefined ? { col } : {}),
    });
  }
  return out;
}

/** Where a tab's paths resolve: the kind of tab, its working directory and home. */
export interface PathLinkContext {
  /**
   * `posix` for a macOS/Linux shell, `windows` for a Windows shell, `wsl` for
   * a WSL distro, `remote` for an SSH or agent shell whose files live on the
   * remote host (#8872).
   */
  flavor: "posix" | "windows" | "wsl" | "remote";
  /** The tab's tracked working directory (the shell's own form), or `null` when unknown. */
  cwd: string | null;
  /** The user's home directory on this machine, for `~/…`; `null` when unknown. */
  home: string | null;
  /** The WSL distribution of a `wsl` tab. */
  distro?: string | null;
  /** The session whose file access reads a `remote` tab's paths. */
  session?: EditorSessionRef;
  /** The terminal tab the context describes. */
  tabId?: string;
}

/** Collapse `.` / `..` segments of `parts` (`..` above the root stays at the root). */
function normalizeSegments(parts: string[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out;
}

function joinPosix(base: string, rel: string): string {
  const parts = normalizeSegments([...base.split("/"), ...rel.split("/")]);
  return `/${parts.join("/")}`;
}

function joinWindows(base: string, rel: string): string {
  const b = base.replace(/\//g, "\\");
  const r = rel.replace(/\//g, "\\");
  const unc = /^\\\\[^\\]+\\[^\\]+/.exec(b);
  const drive = /^[A-Za-z]:/.exec(b);
  const root = unc ? unc[0] : drive ? drive[0].toUpperCase() : "";
  const restOfBase = b.slice(root.length);
  const parts = normalizeSegments([...restOfBase.split("\\"), ...r.split("\\")]);
  return `${root}\\${parts.join("\\")}`;
}

/** A Windows drive path: `C:`, `C:/…` or `C:\\…`. */
const DRIVE_PATH = /^[A-Za-z]:(?:[\\/]|$)/;
/** A Git Bash (MSYS) drive path: `/c` or `/c/…`. */
const MSYS_DRIVE = /^\/([A-Za-z])(?:\/|$)/;

/** `rel` joined to the drive path `base`, in the `C:/x/y` form a Windows SFTP server reads. */
function joinDrive(base: string, rel: string): string {
  return joinWindows(base, rel).replace(/\\/g, "/");
}

/**
 * The path on the remote host that `printed` names in an SSH or agent tab
 * (#8872), or `null` when it cannot be resolved.
 *
 * A POSIX host's paths stay POSIX paths. A Windows host (#8975) is one whose
 * shell reports a drive folder in OSC 7 (`C:/Users/me`: Git Bash's `pwd -W`,
 * the form the shell hook reports): there a drive path (`C:\x`, `C:/x`), a
 * Git Bash drive path (`/c/x`), a path rooted on the cwd's drive (`\x`) and a
 * relative path (`src\main.rs`, `src/main.rs`) all become `C:/x`, the form
 * the session's SFTP stat, editor and file browser read. A drive path is a
 * drive path on any host, so it resolves while the cwd is still unknown; a
 * `/c/x` then stays as printed (the SSH file browser maps it on a Windows
 * server, #6147).
 */
function resolveRemotePath(printed: string, ctx: PathLinkContext): string | null {
  if (/^~(?:[\\/]|$)/.test(printed)) return null; // The remote home is not known here.
  if (DRIVE_PATH.test(printed)) return joinDrive(printed.slice(0, 2), printed.slice(2));
  const cwd = ctx.cwd;
  if (cwd !== null && DRIVE_PATH.test(cwd)) {
    if (printed.startsWith("\\\\")) return null; // A UNC share is not on the SFTP server.
    const msys = MSYS_DRIVE.exec(printed);
    if (msys) return joinDrive(`${msys[1]}:`, printed.slice(2));
    // Git Bash's own root (`/usr/bin`) is not on a drive: it stays as printed.
    if (printed.startsWith("/")) return printed.includes("\\") ? null : joinPosix("/", printed);
    if (printed.startsWith("\\")) return joinDrive(cwd.slice(0, 2), printed);
    return joinDrive(cwd, printed);
  }
  if (printed.includes("\\")) return null;
  if (printed.startsWith("/")) return joinPosix("/", printed);
  return cwd ? joinPosix(cwd, printed) : null;
}

/**
 * The absolute local path `printed` names in a tab described by `ctx`, or
 * `null` when it cannot be resolved (a relative path with no known working
 * directory, `~/…` with no known home, a Windows path in a POSIX shell). A
 * WSL path becomes its `//wsl$/<distro>` share (or the Windows drive for
 * `/mnt/c/…`), the form the local file commands read. A `remote` tab's path
 * is a path on the remote host (see {@link resolveRemotePath}); its `~/…` is
 * not resolved, since the remote home is not known here.
 */
export function resolveTerminalPath(printed: string, ctx: PathLinkContext): string | null {
  if (ctx.flavor === "remote") return resolveRemotePath(printed, ctx);
  if (ctx.flavor === "windows") {
    if (/^[A-Za-z]:[\\/]/.test(printed) || printed.startsWith("\\\\")) {
      return joinWindows(
        printed.startsWith("\\\\") ? printed : printed.slice(0, 2),
        printed.slice(2)
      );
    }
    if (printed.startsWith("~")) {
      return ctx.home ? joinWindows(ctx.home, printed.slice(2)) : null;
    }
    if (printed.startsWith("/") || printed.startsWith("\\")) {
      // Rooted on the working directory's drive.
      const drive = ctx.cwd ? /^[A-Za-z]:/.exec(ctx.cwd)?.[0] : undefined;
      return drive ? joinWindows(drive, printed) : null;
    }
    return ctx.cwd ? joinWindows(ctx.cwd, printed) : null;
  }
  // POSIX and WSL shells print POSIX paths.
  if (/^[A-Za-z]:[\\/]/.test(printed) || printed.includes("\\")) return null;
  let absolute: string | null;
  if (printed.startsWith("/")) absolute = joinPosix("/", printed);
  else if (printed.startsWith("~/")) {
    // The distro's or remote host's home is not known here.
    if (ctx.flavor === "wsl") return null;
    absolute = ctx.home ? joinPosix(ctx.home, printed.slice(2)) : null;
  } else absolute = ctx.cwd ? joinPosix(ctx.cwd, printed) : null;
  if (absolute === null) return null;
  if (ctx.flavor === "wsl") return ctx.distro ? wslToWindowsPath(absolute, ctx.distro) : null;
  return absolute;
}
