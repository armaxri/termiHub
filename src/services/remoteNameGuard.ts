/**
 * Skip and report remote entries whose name is not one safe path component
 * (#7293, SEC-01). The copy engines (the pane copy and the folder paste) ask a
 * guard about every name a remote listing gave them before they join it onto a
 * destination folder. A rejected entry is never written and never renamed: it
 * is skipped, and the copy ends with one failure toast that lists them all.
 */

import { toast } from "@/components/ui";
import { t, tf, type MessageId } from "@/i18n/catalog";
import type { FileEntry } from "@/types/connection";
import { isWindows } from "@/utils/platform";
import { entryNameProblem, type EntryNameProblem } from "@/utils/remoteEntryName";

/** The catalog id of each problem's wording. */
const PROBLEM_TEXT: Record<EntryNameProblem, MessageId> = {
  empty: "transfer.unsafeName.problem.empty",
  dot_name: "transfer.unsafeName.problem.dotName",
  separator: "transfer.unsafeName.problem.separator",
  control_character: "transfer.unsafeName.problem.controlCharacter",
  drive_prefix: "transfer.unsafeName.problem.drivePrefix",
  windows_invalid_character: "transfer.unsafeName.problem.windowsInvalidCharacter",
  windows_reserved_name: "transfer.unsafeName.problem.windowsReservedName",
  trailing_dot_or_space: "transfer.unsafeName.problem.trailingDotOrSpace",
};

/** The plain wording of a problem ("the name contains a path separator"). */
export function describeEntryNameProblem(problem: EntryNameProblem): string {
  return t(PROBLEM_TEXT[problem]);
}

/** Show a name with its control characters visible (`a\nb`, not a line break). */
function printable(name: string): string {
  return JSON.stringify(name).slice(1, -1);
}

/** One skipped entry: where it was listed, and why it was skipped. */
export interface RejectedEntry {
  path: string;
  name: string;
  problem: EntryNameProblem;
}

/**
 * Collects the entries one copy skipped. `windows` selects the Windows rules,
 * for a copy onto this computer when it runs Windows.
 */
export class RemoteNameGuard {
  readonly rejected: RejectedEntry[] = [];
  private readonly windows: boolean;

  constructor(windows: boolean) {
    this.windows = windows;
  }

  /** A guard for a copy onto this computer. */
  static forLocalDestination(): RemoteNameGuard {
    return new RemoteNameGuard(isWindows());
  }

  /** A guard for a copy onto a remote session (the base rules only). */
  static forRemoteDestination(): RemoteNameGuard {
    return new RemoteNameGuard(false);
  }

  /** Whether `entry` may be copied; a rejected entry is recorded. */
  accept(entry: FileEntry): boolean {
    const problem = entryNameProblem(entry.name, this.windows);
    if (problem === null) return true;
    this.rejected.push({ path: entry.path, name: entry.name, problem });
    return false;
  }

  /**
   * Throw when a top-level entry the user picked has an unsafe name, so its
   * copy fails (and a move keeps its source) instead of writing it.
   */
  require(entry: FileEntry): void {
    const problem = entryNameProblem(entry.name, this.windows);
    if (problem === null) return;
    throw new Error(
      tf("transfer.unsafeName.refused", {
        name: printable(entry.name),
        problem: describeEntryNameProblem(problem),
      })
    );
  }

  /**
   * Report the skipped entries in one failure toast; nothing when none were.
   * `sourceKept` says a move left its source in place because of them.
   */
  report(sourceKept = false): void {
    const count = this.rejected.length;
    if (count === 0) return;
    const [first] = this.rejected;
    const reason =
      count === 1
        ? tf("transfer.unsafeName.skipped.reason.one", {
            problem: describeEntryNameProblem(first.problem),
          })
        : t("transfer.unsafeName.skipped.reason");
    toast.failure({
      title:
        count === 1
          ? tf("transfer.unsafeName.skipped.title.one", { name: printable(first.name) })
          : tf("transfer.unsafeName.skipped.title", { count }),
      reason,
      ...(sourceKept ? { next: t("transfer.unsafeName.sourceKept") } : {}),
      details: this.rejected.map((r) =>
        tf("transfer.unsafeName.detail", {
          path: printable(r.path),
          problem: describeEntryNameProblem(r.problem),
        })
      ),
    });
  }
}
