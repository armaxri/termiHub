import type { FileEntry } from "@/types/connection";
import type { ConnectionConfig } from "@/types/terminal";
import { describeEntries } from "@/utils/fileDragMove";
import { quoteName } from "@/utils/joinWords";
import { toDisplayPath } from "@/utils/paths";
import { getPlatform, type Platform } from "@/utils/platform";
import { quotePath } from "@/utils/quotePath";
import { getWslDistroName, windowsToWslPath } from "@/utils/shell-detection";
import { isLocalConnectionConfig, isWslConnectionConfig } from "@/utils/typedConnectionConfig";
import type { FileDropHighlight } from "./fileListDnd";

/**
 * File rows dropped on a terminal pane (#8932): releasing a row of the File
 * browser or a Transfer pane over a terminal types its quoted path into that
 * pane's session, the same as a file dropped from Finder or Explorer
 * (`usePaneFileDrop`). Terminal panes live in another `DndContext` (each tab
 * group has its own), so they are not dnd-kit droppables: each pane registers
 * its terminal area here and a file drag hit-tests the pointer against them.
 */

/** Where the dragged rows' files are: this computer, or a session's host. */
export type FileRowHost = { kind: "local" } | { kind: "session"; sessionId: string };

/** What a terminal pane runs in: a local shell, a WSL shell, or a session's host. */
export type TerminalHost =
  | { kind: "local" }
  | { kind: "wsl"; distro: string | null }
  | { kind: "session"; sessionId: string };

/** One terminal pane that takes file-row drops. */
export interface TerminalFileDropTarget {
  /** The pane's terminal area: a drop inside its box lands here. */
  element: HTMLElement;
  /** The terminal's name, shown in the drag chip. */
  title: string;
  host: TerminalHost;
  /** Type `text` into the pane's session, as an OS file drop does. */
  insert: (text: string) => Promise<void>;
  /** Show (or clear, `null`) the pane's drop look while a row drag hovers it. */
  setRowDragOver?: (highlight: FileDropHighlight) => void;
}

const targets = new Set<TerminalFileDropTarget>();

/** Register a terminal pane as a file-row drop target; returns the unregister. */
export function registerTerminalFileDropTarget(target: TerminalFileDropTarget): () => void {
  targets.add(target);
  return () => {
    targets.delete(target);
  };
}

/**
 * The terminal pane whose box holds the point (`x`, `y`, CSS pixels), or
 * `null`. A hidden pane (an inactive tab group, a pane behind a zoomed one)
 * has an empty box and is never hit.
 */
export function terminalFileDropTargetAt(x: number, y: number): TerminalFileDropTarget | null {
  for (const target of targets) {
    const rect = target.element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return target;
  }
  return null;
}

/** What a terminal pane runs in, from its tab's connection config. */
export function terminalHostOf(
  config: ConnectionConfig | null | undefined,
  sessionId: string
): TerminalHost {
  if (isWslConnectionConfig(config))
    return { kind: "wsl", distro: config.config.distribution ?? null };
  if (isLocalConnectionConfig(config)) {
    const shell = config.config.shell ?? config.config.shellType ?? null;
    const distro = shell ? getWslDistroName(shell) : null;
    return distro ? { kind: "wsl", distro } : { kind: "local" };
  }
  return { kind: "session", sessionId };
}

/** What releasing file rows over a terminal does: type `text`, or refuse with `hint`. */
export type TerminalDropPlan = { kind: "ok"; text: string } | { kind: "refuse"; hint: string };

/**
 * Whether rows from `source` may be typed into a terminal on `host`, and what
 * is typed: only into a terminal on the rows' own host. This computer's
 * files go into a local shell (in its native form) or a WSL shell (as the
 * `/mnt/…` path WSL reads); a session's files go into that session's own
 * terminal. Every other pair is refused with the reason.
 */
export function planTerminalFileDrop(
  entries: FileEntry[],
  source: FileRowHost | null,
  target: Pick<TerminalFileDropTarget, "host" | "title">,
  platform: Platform = getPlatform()
): TerminalDropPlan {
  const what = entries.length === 1 ? "the path" : "the paths";
  const into = quoteName(target.title);
  if (entries.length === 0 || !source) {
    return { kind: "refuse", hint: `Can't type ${what} into ${into}` };
  }
  const { host } = target;
  let paths: string[];
  if (source.kind === "local") {
    if (host.kind === "session") {
      return {
        kind: "refuse",
        hint: `Can't type ${what} into ${into}: it runs on another computer`,
      };
    }
    paths = entries.map((e) =>
      host.kind === "wsl" ? windowsToWslPath(e.path) : toDisplayPath(e.path, platform, "local")
    );
  } else {
    if (host.kind !== "session" || host.sessionId !== source.sessionId) {
      return {
        kind: "refuse",
        hint: `Can't type ${what} into ${into}: ${describeEntries(entries)} ${
          entries.length === 1 ? "is" : "are"
        } on another host`,
      };
    }
    paths = entries.map((e) => e.path);
  }
  return { kind: "ok", text: paths.map(quotePath).join(" ") };
}
