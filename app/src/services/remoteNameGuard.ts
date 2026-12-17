/**
 * Skip and report remote entries whose name is not one safe path component
 * (#7293). The copy engines (the pane copy and the folder paste) ask a
 * guard about every name a remote listing gave them before they join it onto a
 * destination folder. A rejected entry is never written and never renamed: it
 * is skipped, and the copy ends with one failure toast that lists them all.
 *
 * Two more names are skipped the same way (#7728): one that was not valid
 * UTF-8 on its system, which a listing decodes lossily (its bytes become
 * U+FFFD, so the name and its path no longer address the file), and, in a
 * folder copy, one that lands on a sibling already copied because the
 * destination compares names without case.
 *
 * A name that is not valid UTF-8 is copied by its bytes instead (#7842,
 * #7853) when its entry carries them (`rawPath`) and the destination holds
 * names as bytes: the same session, this computer on Linux, an agent host or
 * an SFTP server (`sessionKeepsRawNames`, #7825), also from another session
 * (#7946).
 *
 * On macOS and Windows, this computer can't hold such a name at all. A copy
 * onto it says so, and points to Download (Save as… under a valid name) or
 * renaming it first (#7868).
 */

import { toast } from "@/components/ui";
import { t, tf, type MessageId } from "@/i18n/catalog";
import type { FileEntry } from "@/types/connection";
import { foldFileName } from "@/utils/fileDragMove";
import { isMac, isWindows } from "@/utils/platform";
import { displayAddress } from "@/utils/rawPath";
import { isRawAddressed, isUndecodableEntry } from "@/utils/undecodableName";
import { entryNameProblem, type EntryNameProblem } from "@/utils/remoteEntryName";

/**
 * Why a copy skips a name: one of the path-component problems (#7293), a
 * name that was not valid UTF-8 on its system, or a sibling that lands on an
 * earlier one on a case-insensitive destination (#7728).
 */
export type GuardProblem = EntryNameProblem | "undecodable" | "case_collision";

/** What a lossy decode puts in place of bytes that are not valid UTF-8. */
const REPLACEMENT_CHARACTER = "\uFFFD";

/** The catalog id of each problem's wording. */
const PROBLEM_TEXT: Record<GuardProblem, MessageId> = {
  empty: "transfer.unsafeName.problem.empty",
  dot_name: "transfer.unsafeName.problem.dotName",
  separator: "transfer.unsafeName.problem.separator",
  control_character: "transfer.unsafeName.problem.controlCharacter",
  drive_prefix: "transfer.unsafeName.problem.drivePrefix",
  windows_invalid_character: "transfer.unsafeName.problem.windowsInvalidCharacter",
  windows_reserved_name: "transfer.unsafeName.problem.windowsReservedName",
  trailing_dot_or_space: "transfer.unsafeName.problem.trailingDotOrSpace",
  undecodable: "transfer.unsafeName.problem.undecodable",
  case_collision: "transfer.unsafeName.problem.caseCollision",
};

/** The plain wording of a problem ("the name contains a path separator"). */
export function describeEntryNameProblem(problem: GuardProblem): string {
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
  problem: GuardProblem;
}

/**
 * Whether this computer's files take a name that is not valid UTF-8 by its
 * bytes (#7853): on Linux. Windows names are UTF-16, and macOS (APFS)
 * refuses such a name.
 */
export function localKeepsRawNames(): boolean {
  return !isWindows() && !isMac();
}

/** How a {@link RemoteNameGuard} checks names. */
interface NameRules {
  /** Apply the path-component rules (a remote name joined onto a folder). */
  pathComponent: boolean;
  /** Apply the Windows rules too, for a copy onto this computer on Windows. */
  windows: boolean;
  /** The destination compares names without case (macOS, Windows). */
  ignoreCase: boolean;
  /**
   * The destination holds names as bytes and takes a raw address: the
   * filesystem the names were listed on (one session, #7842), this computer
   * on Linux, or an agent host (#7853). A name that is not valid UTF-8 is
   * then copied by its bytes instead of skipped, when its entry carries them.
   */
  rawNamesKept: boolean;
  /**
   * The destination is this computer, and it can't hold a name that is not
   * valid UTF-8 (macOS, Windows): such a name gets its own reason and a way
   * out (#7868).
   */
  hereHoldsNoRawNames: boolean;
}

/**
 * Collects the entries one copy skipped. `windows` selects the Windows rules,
 * for a copy onto this computer when it runs Windows; `ignoreCase` says the
 * destination treats names that differ only in case as one (#7728).
 */
export class RemoteNameGuard {
  readonly rejected: RejectedEntry[] = [];
  private readonly rules: NameRules;

  constructor(
    windows: boolean,
    ignoreCase = false,
    pathComponent = true,
    rawNamesKept = false,
    hereHoldsNoRawNames = false
  ) {
    this.rules = { pathComponent, windows, ignoreCase, rawNamesKept, hereHoldsNoRawNames };
  }

  /**
   * A guard for a copy onto this computer. On Linux a name that is not valid
   * UTF-8 keeps its bytes (#7853); Windows names are UTF-16, and APFS refuses
   * such a name, so there it is skipped.
   */
  static forLocalDestination(): RemoteNameGuard {
    const keepsRaw = localKeepsRawNames();
    return new RemoteNameGuard(isWindows(), isWindows() || isMac(), true, keepsRaw, !keepsRaw);
  }

  /**
   * A guard for a copy onto a remote session (the base rules only).
   * `rawNamesKept`: the names come from that session (#7842), or the
   * destination holds names as bytes (an SFTP server or an agent host,
   * `sessionKeepsRawNames`, #7946), so one that is not valid UTF-8 is copied
   * by its bytes when its entry carries them.
   */
  static forRemoteDestination(rawNamesKept = false): RemoteNameGuard {
    return new RemoteNameGuard(false, false, true, rawNamesKept);
  }

  /**
   * A guard for names this computer listed (an upload): only a name that was
   * not valid UTF-8 is skipped (#7728), as its lossy path names no file here.
   * `destKeepsRawNames`: the destination session holds names as bytes (an
   * agent host, `sessionKeepsRawNames`), so such a name is uploaded by its
   * bytes instead (#7853).
   */
  static forLocalSource(destKeepsRawNames = false): RemoteNameGuard {
    return new RemoteNameGuard(false, false, false, destKeepsRawNames);
  }

  /**
   * Why `entry` may not be copied on its own, or `null` when it may. A name
   * the backend flagged as not valid UTF-8 (#7735) is undecodable; a backend
   * that cannot flag it (FTP, Docker, an older agent) is still caught by its
   * U+FFFD.
   */
  private problemOf(entry: FileEntry): GuardProblem | null {
    const { name } = entry;
    if (isUndecodableEntry(entry)) {
      // Copied by its bytes onto a filesystem that holds names as bytes
      // (#7842, #7853): those bytes are one name, never a separator or
      // `.`/`..`.
      return this.rules.rawNamesKept && isRawAddressed(entry) ? null : "undecodable";
    }
    if (this.rules.pathComponent) {
      const problem = entryNameProblem(name, this.rules.windows);
      if (problem !== null) return problem;
    }
    return name.includes(REPLACEMENT_CHARACTER) ? "undecodable" : null;
  }

  /**
   * Whether `entry` may be copied; a rejected entry is recorded. `siblings`,
   * one set per folder, holds the names already accepted from the same
   * listing: an entry that lands on one of them at the destination is
   * rejected, so it never overwrites it (#7728).
   */
  accept(entry: FileEntry, siblings?: Set<string>): boolean {
    let problem = this.problemOf(entry);
    if (problem === null && siblings) {
      const key = this.rules.ignoreCase ? foldFileName(entry.name) : entry.name;
      if (siblings.has(key)) problem = "case_collision";
      else siblings.add(key);
    }
    if (problem === null) return true;
    this.rejected.push({ path: entry.path, name: entry.name, problem });
    return false;
  }

  /**
   * Whether `problem` is a name that is not valid UTF-8 copied onto this
   * computer, which can't hold it (#7868).
   */
  private cantHoldHere(problem: GuardProblem): boolean {
    return problem === "undecodable" && this.rules.hereHoldsNoRawNames;
  }

  /** The plain wording of `problem` for this copy's destination. */
  private describe(problem: GuardProblem): string {
    return this.cantHoldHere(problem)
      ? t("files.undecodableName.copyHere.problem")
      : describeEntryNameProblem(problem);
  }

  /**
   * Throw when a top-level entry the user picked has a name that may not be
   * copied, so its copy fails (and a move keeps its source) instead of
   * writing it.
   */
  require(entry: FileEntry): void {
    const problem = this.problemOf(entry);
    if (problem === null) return;
    if (this.cantHoldHere(problem)) {
      throw new Error(
        tf("files.undecodableName.copyHere.refused", { name: printable(entry.name) })
      );
    }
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
    // Only names this computer can't hold: say so, and how to get them here
    // instead (#7868). "Could land outside the folder" does not apply.
    const cantHold = this.rejected.every((r) => this.cantHoldHere(r.problem));
    let reason: string;
    if (cantHold) {
      reason = t(
        count === 1
          ? "files.undecodableName.copyHere.reason.one"
          : "files.undecodableName.copyHere.reason"
      );
    } else {
      reason =
        count === 1
          ? tf("transfer.unsafeName.skipped.reason.one", {
              problem: describeEntryNameProblem(first.problem),
            })
          : t("transfer.unsafeName.skipped.reason");
    }
    const next = [
      ...(this.rejected.some((r) => this.cantHoldHere(r.problem))
        ? [t("files.undecodableName.copyHere.next")]
        : []),
      ...(sourceKept ? [t("transfer.unsafeName.sourceKept")] : []),
    ].join(" ");
    toast.failure({
      title:
        count === 1
          ? tf("transfer.unsafeName.skipped.title.one", { name: printable(first.name) })
          : tf("transfer.unsafeName.skipped.title", { count }),
      reason,
      ...(next ? { next } : {}),
      details: this.rejected.map((r) =>
        tf("transfer.unsafeName.detail", {
          path: printable(displayAddress(r.path)),
          problem: this.describe(r.problem),
        })
      ),
    });
  }
}
