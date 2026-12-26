import type { BroadcastScope } from "@/types/terminal";
import { t } from "@/i18n/catalog";

/**
 * What a toggle command does now, not what it can do (#8734): the palette names
 * each toggle by what Enter would do in the app's current state, the way the
 * record command always did. Every toggle's label comes from here, so they all
 * read and behave alike.
 *
 * The functions are pure: they take the state and return the label. The live
 * state is read by `useCommandStateLabels`.
 */

/** The state the toggle commands' labels are made from. */
export interface CommandToggleState {
  /** A recording runs. */
  recording: boolean;
  /** The active terminal tab's title, or null when no terminal tab is active. */
  runTarget: string | null;
  /** Input is broadcast now. */
  broadcasting: boolean;
  /** The scope a new broadcast starts with. */
  lastBroadcastScope: BroadcastScope;
  /** The active terminal's session writes its output to a file. */
  logging: boolean;
  /** The running automation Enter would stop, named as the toolbar chip names it; null when none. */
  runningAutomation: string | null;
  /** The active tab is pinned. */
  pinned: boolean;
  /** A tab is maximized over the window (the panel zoom overlay, #8864). */
  maximized: boolean;
}

/** The record command: start in the active terminal, or stop. */
export function recordLabelOf(recording: boolean, runTarget: string | null): string {
  if (recording) return "Stop recording";
  return runTarget === null ? "Open a terminal and record" : `Start recording in ${runTarget}`;
}

/**
 * The broadcast command: stop, or start with the scope it starts with. A
 * remembered custom selection is never widened: Enter opens the scope dialog.
 */
export function broadcastLabelOf(broadcasting: boolean, lastScope: BroadcastScope): string {
  if (broadcasting) return "Stop broadcasting input";
  if (lastScope === "all") return "Start broadcasting to all terminals";
  if (lastScope === "panel") return "Start broadcasting to this panel";
  return "Start broadcasting input…";
}

/** The session logging command, in the words of the toolbar's "…" menu. */
export function loggingLabelOf(logging: boolean): string {
  return logging ? t("terminalToolbar.logging.stop") : t("terminalToolbar.logging.start");
}

/** Run automation…: the picker, or stop the running one as its chip names it. */
export function runAutomationLabelOf(runningAutomation: string | null): string {
  return runningAutomation ?? t("terminalToolbar.play.start");
}

/** The pin command: pin the active tab, or unpin it. */
export function pinLabelOf(pinned: boolean): string {
  return pinned ? "Unpin tab" : "Pin tab";
}

/**
 * Maximize panel: maximize the tab, or restore it while it is maximized
 * (#8864). Never "close": leaving the maximized view keeps the tab and its
 * session.
 */
export function maximizeLabelOf(maximized: boolean): string {
  return maximized ? "Restore panel" : "Maximize panel";
}

/**
 * Each toggle's label from the part of the state it reads (#8735): `null` when
 * that part is not given, so a caller that knows only some of the state (a
 * tab's own menu knows whether that tab is pinned) gets the toggles it can name.
 */
const STATE_LABELS: Readonly<
  Record<string, (state: Partial<CommandToggleState>) => string | null>
> = {
  "toggle-macro-recording": (s) =>
    s.recording === undefined ? null : recordLabelOf(s.recording, s.runTarget ?? null),
  "toggle-broadcast": (s) =>
    s.broadcasting === undefined
      ? null
      : broadcastLabelOf(s.broadcasting, s.lastBroadcastScope ?? "custom"),
  "toggle-session-logging": (s) => (s.logging === undefined ? null : loggingLabelOf(s.logging)),
  "play-macro": (s) =>
    s.runningAutomation === undefined ? null : runAutomationLabelOf(s.runningAutomation),
  "toggle-pin-tab": (s) => (s.pinned === undefined ? null : pinLabelOf(s.pinned)),
  "zoom-panel": (s) => (s.maximized === undefined ? null : maximizeLabelOf(s.maximized)),
};

/**
 * One toggle's label in `state`, or `null` when the action is no toggle or
 * `state` lacks what its label is made from. `actionLabel` reads this.
 */
export function commandStateLabel(
  action: string,
  state: Partial<CommandToggleState>
): string | null {
  return STATE_LABELS[action]?.(state) ?? null;
}

/** Each toggle command's label now, keyed by its keybinding action id. */
export function commandStateLabels(state: CommandToggleState): Readonly<Record<string, string>> {
  const labels: Record<string, string> = {};
  for (const action of Object.keys(STATE_LABELS)) {
    labels[action] = commandStateLabel(action, state) ?? "";
  }
  return labels;
}
