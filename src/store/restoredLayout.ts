/**
 * Small helpers shared by the three places a saved layout is placed into a
 * window (last-session restore, workspace launch, a restore-spawned secondary
 * window): which group to show, and the notice that names tabs which could not
 * come back (#7057).
 */

import type { WorkspaceTabGroupDef } from "@/types/workspace";
import type { SkippedRestoreTab } from "@/utils/workspaceTabKinds";
import { toast } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";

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
 * Name the tabs a restore could not bring back (#7057) — an unsaved buffer, a
 * file on a remote session, a deleted connection — so none disappears silently.
 */
export function announceSkippedRestoreTabs(skipped: readonly SkippedRestoreTab[]): void {
  if (skipped.length === 0) return;
  const message = skippedRestoreMessage(skipped);
  frontendLog("workspace", message);
  // toast-policy: explains-outcome — these tabs are missing, and this says why
  toast.info(message, { id: "restore-skipped-tabs" });
}
