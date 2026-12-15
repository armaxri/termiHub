/**
 * The one "ask before closing a live session" choice (#5844).
 *
 * It replaced two overlapping switches — one for the close-tab shortcut, one
 * for pointer closes — whose interaction ("which wins on Cmd+W?") was unclear.
 * The single choice states it directly. The backend's v2 → v3 settings step
 * folds the two old flags into it without losing an opt-out
 * (`migrate_close_confirm` in `app/src-tauri/src/connection/settings.rs`).
 *
 * `"running"` (the default, #6751) asks only while a program runs in the
 * session, so an idle prompt closes at once. Whether one runs comes from the
 * shell's OSC 133 marks; a session whose shell does not report them counts as
 * running, so it still asks.
 */
import type { AppSettings } from "@/types/connection";
import type { CloseLiveSessionConfirm } from "@/types/generated/CloseLiveSessionConfirm";
import type { CommandActivity } from "@/services/commandMarks";

export type { CloseLiveSessionConfirm };

/** What started a close: a pointer gesture (X, middle-click, menu, panel close) or a shortcut. */
export type TabCloseTrigger = "pointer" | "shortcut";

/** What a session is doing, for the `"running"` choice (#6751). */
export type SessionActivityState = CommandActivity["state"];

/** The built-in default: ask only while a program is running (#6751). */
export const DEFAULT_CLOSE_LIVE_SESSION_CONFIRM: CloseLiveSessionConfirm = "running";

/** Every choice, in the order the Settings select lists them. */
export const CLOSE_LIVE_SESSION_CONFIRM_CHOICES: readonly CloseLiveSessionConfirm[] = [
  "running",
  "always",
  "shortcut",
  "pointer",
  "never",
];

/** The stored choice, or the default when it is unset or not a known value. */
export function resolveCloseConfirm(
  settings: Pick<AppSettings, "closeLiveSessionConfirm">
): CloseLiveSessionConfirm {
  const stored = settings.closeLiveSessionConfirm;
  return stored && CLOSE_LIVE_SESSION_CONFIRM_CHOICES.includes(stored)
    ? stored
    : DEFAULT_CLOSE_LIVE_SESSION_CONFIRM;
}

/**
 * Whether `choice` asks before a close started by `trigger` of a session doing
 * `activity`. `"running"` asks unless the session is known to be idle, so an
 * unknown activity (the default when a caller cannot tell) always asks.
 */
export function closeConfirmAsks(
  choice: CloseLiveSessionConfirm,
  trigger: TabCloseTrigger,
  activity: SessionActivityState = "unknown"
): boolean {
  if (choice === "running") return activity !== "idle";
  return choice === "always" || choice === trigger;
}

/** Whether the current settings ask before a close started by `trigger` (see {@link closeConfirmAsks}). */
export function settingsAskBeforeClose(
  settings: Pick<AppSettings, "closeLiveSessionConfirm">,
  trigger: TabCloseTrigger,
  activity: SessionActivityState = "unknown"
): boolean {
  return closeConfirmAsks(resolveCloseConfirm(settings), trigger, activity);
}

/**
 * The choice after "Don't ask again" in a dialog raised by `trigger`: stop
 * asking for that kind of close only, so the other kind keeps its confirm.
 * `"running"` does not tell the kinds apart and only asked because a program
 * runs, so opting out of it stops asking at all (#6751).
 */
export function closeConfirmWithout(
  choice: CloseLiveSessionConfirm,
  trigger: TabCloseTrigger
): CloseLiveSessionConfirm {
  if (choice === "running") return "never";
  if (choice === "always") return trigger === "shortcut" ? "pointer" : "shortcut";
  return choice === trigger ? "never" : choice;
}
