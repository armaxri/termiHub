/**
 * Small helpers shared by the three places a saved layout is placed into a
 * window (last-session restore, workspace launch, a restore-spawned secondary
 * window): which group to show, and the notice that names tabs which could not
 * come back (#7057).
 */

import type { WorkspaceTabGroupDef } from "@/types/workspace";
import { DELETED_CONNECTION_REASON, type SkippedRestoreTab } from "@/utils/workspaceTabKinds";
import { toast } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { t, tf } from "@/i18n/catalog";

/**
 * The index of the group to show among `defs` (built one to one into groups):
 * the group saved as shown in its window (#7057), else `fallback` (a last
 * session's `activeGroupIndex`), clamped into range.
 */
export function shownGroupIndex(defs: readonly WorkspaceTabGroupDef[], fallback = 0): number {
  const flagged = defs.findIndex((def) => def.active === true);
  if (flagged >= 0) return flagged;
  return Math.min(Math.max(fallback, 0), Math.max(defs.length - 1, 0));
}

/** The one-line notice naming the tabs a restore skipped. */
export function skippedRestoreMessage(skipped: readonly SkippedRestoreTab[]): string {
  const names = skipped.map((s) => `${s.title} (${s.reason})`).join(", ");
  const count = skipped.length === 1 ? "1 tab" : `${skipped.length} tabs`;
  return `Couldn't reopen ${count}: ${names}`;
}

/**
 * Why a workspace launch opened nothing (#9277), for its toast's description,
 * from the tabs the build skipped (the reasons {@link skippedRestoreMessage}
 * names): "It has no tabs.", "Its 3 connections were deleted.", or the skipped
 * tabs with their reasons.
 */
export function nothingToLaunchReason(skipped: readonly SkippedRestoreTab[]): string {
  if (skipped.length === 0) return t("workspace.noTabs.empty");
  if (skipped.every((tab) => tab.reason === DELETED_CONNECTION_REASON)) {
    return skipped.length === 1
      ? t("workspace.noTabs.deletedOne")
      : tf("workspace.noTabs.deletedMany", { count: skipped.length });
  }
  return `${skippedRestoreMessage(skipped)}.`;
}

/** At most this many lost tabs are named in the warning's description. */
const MAX_NAMED_LOST = 3;

/** `names` quoted and joined as prose: “a”, “b” and “c”. */
function quotedList(names: readonly string[]): string {
  const quoted = names.map((name) => `“${name}”`);
  if (quoted.length === 1) return quoted[0];
  return `${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}`;
}

/** The warning for tabs whose unsaved text a restore could not bring back (#8359). */
export interface LostTextNotice {
  title: string;
  description: string;
  /** Every lost tab, a line each, when there are too many to name in the description. */
  details?: string[];
}

/**
 * The notice for tabs whose text existed nowhere else (an editor buffer never
 * saved to a file): it says plainly which tabs, why, and that the text is lost.
 * Several lost tabs make one notice.
 */
export function lostTextNotice(lost: readonly SkippedRestoreTab[]): LostTextNotice {
  const titles = lost.map((s) => s.title);
  if (titles.length === 1) {
    return {
      title: `Couldn't reopen ${quotedList(titles)}`,
      description: "It was never saved, so its text is lost.",
    };
  }
  const title = `Couldn't reopen ${titles.length} unsaved tabs`;
  if (titles.length <= MAX_NAMED_LOST) {
    return {
      title,
      description: `${quotedList(titles)} were never saved, so their text is lost.`,
    };
  }
  return { title, description: "They were never saved, so their text is lost.", details: titles };
}

/**
 * Name the tabs a restore could not bring back (#7057) — an unsaved buffer, a
 * file on a remote session, a deleted connection — so none disappears silently.
 *
 * Tabs whose text is gone with them (a buffer never saved, #8359) get one
 * warning that stays until dismissed: it is raised while the window is still
 * coming up, when a toast that went away on its own would be missed. The rest
 * lost nothing that cannot be opened again, so an info notice names them.
 */
export function announceSkippedRestoreTabs(skipped: readonly SkippedRestoreTab[]): void {
  const lost = skipped.filter((s) => s.lostText);
  const other = skipped.filter((s) => !s.lostText);
  if (lost.length > 0) {
    const notice = lostTextNotice(lost);
    frontendLog("workspace", `${notice.title}: ${notice.description}`);
    toast.warning(notice.title, {
      id: "restore-lost-text",
      description: notice.description,
      details: notice.details,
      duration: Infinity,
      testId: "restore-lost-text",
    });
  }
  if (other.length > 0) {
    const message = skippedRestoreMessage(other);
    frontendLog("workspace", message);
    // toast-policy: explains-outcome — these tabs are missing, and this says why
    toast.info(message, { id: "restore-skipped-tabs" });
  }
}
