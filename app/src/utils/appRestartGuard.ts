/**
 * The one guard in front of every restart termiHub starts itself (#8569):
 * "Restart to update" (the update popup, Settings ▸ Updates and the
 * downloaded toast), "Restore and restart" and "Undo and restart".
 *
 * A restart ends the app, so it asks the question a quit asks (#4296): every
 * window classifies its tabs with the window-close rules, and one that would
 * end a live session (a local shell, a serial port, a one-shot SSH session)
 * or discard an unsaved editor shows the close decision dialog, worded for
 * this restart. Background (persistent and agent) sessions keep running and
 * never stop it. Each window also writes its pending layout and session
 * changes first, so the tabs come back after the restart.
 */

import { requestRestartConsent } from "@/services/api";
import type { AppRestartReason } from "@/types/window";

/**
 * Ask every window whether termiHub may restart for `reason`. Resolves `true`
 * when it may: straight away when nothing would be lost, otherwise once the
 * user chose to restart in every dialog. Resolves `false` when the user
 * cancelled, which keeps everything open; the caller then must not restart
 * (nor apply anything that needs the restart).
 */
export async function confirmAppRestart(reason: AppRestartReason): Promise<boolean> {
  return (await requestRestartConsent(reason)) === true;
}
