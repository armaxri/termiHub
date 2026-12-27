/**
 * A terminal tab's unseen activity (#8360): whether its terminal printed
 * output or rang the bell (BEL) while the tab was not shown.
 *
 * A user who starts a long build in one tab and switches to another could not
 * tell from the strip, the tab list or the palette that the build printed its
 * result or beeped. Each terminal now reports its output and its bell here
 * while it is off screen ({@link reportTabActivity}); the tab, its tab-list
 * row and its palette row draw the mark ({@link TabActivityMark}), and it goes
 * when the tab is shown ({@link markTabActivitySeen}).
 *
 * A bell outranks output: a tab that rang keeps its bell mark until shown,
 * whatever it prints after. The output mark can be switched off in Settings ▸
 * Terminal (`backgroundTabOutputMark`); the bell mark is always on. A bell on
 * the shown tab, and the OS attention request of an unfocused window, are
 * `terminalBell.ts`'s (#8495), fed from the same listener.
 */

import { create } from "zustand";

import { enqueueAnnouncement } from "@/services/announcer";
import { clock } from "@/utils/clock";

/** What a tab did while it was not shown: printed output, or rang the bell. */
export type TabActivity = "output" | "bell";

/**
 * How long a terminal ignores its output after it starts (ms): its session's
 * banner, its first prompt and a replayed scrollback are not news, so a tab
 * restored or opened in the background is not marked for them.
 */
export const OUTPUT_SETTLE_MS = 1500;

/**
 * The least time between two bell announcements for the same tab (ms): a
 * program that rings over and over is spoken once, not on every BEL.
 */
export const BELL_ANNOUNCE_INTERVAL_MS = 30_000;

/** The words for each activity: the mark's tooltip and accessible name. */
export const TAB_ACTIVITY_LABELS: Record<TabActivity, string> = {
  output: "New output",
  bell: "Bell rang",
};

interface TabActivityState {
  /** Each tab's unseen activity, by tab id; a tab with none is absent. */
  activity: Record<string, TabActivity>;
  /** Record `kind` for tab `tabId`; a bell is never downgraded to output. */
  report: (tabId: string, kind: TabActivity) => void;
  /** The tab was shown or closed: its activity has been seen and goes. */
  clear: (tabId: string) => void;
}

export const useTabActivityStore = create<TabActivityState>((set) => ({
  activity: {},
  report: (tabId, kind) =>
    set((s) => {
      const current = s.activity[tabId];
      if (current === kind || current === "bell") return s;
      return { activity: { ...s.activity, [tabId]: kind } };
    }),
  clear: (tabId) =>
    set((s) => {
      if (!(tabId in s.activity)) return s;
      const activity = { ...s.activity };
      delete activity[tabId];
      return { activity };
    }),
}));

/** When each tab's bell was last announced, for the rate limit. */
const lastBellAnnounced = new Map<string, number>();

/**
 * Report that a terminal's tab printed output or rang the bell. A tab that is
 * shown (`onScreen`) is never marked: its user sees the output. A bell on a
 * tab that is not shown is also announced, politely and at most once per
 * {@link BELL_ANNOUNCE_INTERVAL_MS} per tab, with the tab's name.
 */
export function reportTabActivity(
  tabId: string,
  kind: TabActivity,
  { onScreen, title }: { onScreen: boolean; title?: string }
): void {
  if (onScreen) return;
  useTabActivityStore.getState().report(tabId, kind);
  if (kind === "bell") announceBell(tabId, title);
}

/** Whether tab `tabId`'s bell may be spoken now; if so, start its interval. */
function takeBellAnnouncement(tabId: string): boolean {
  const now = clock.now();
  const last = lastBellAnnounced.get(tabId);
  if (last !== undefined && now - last < BELL_ANNOUNCE_INTERVAL_MS) return false;
  lastBellAnnounced.set(tabId, now);
  return true;
}

function announceBell(tabId: string, title: string | undefined): void {
  if (!takeBellAnnouncement(tabId)) return;
  const name = title?.trim() || "a background tab";
  enqueueAnnouncement({
    text: `Bell in ${name}`,
    politeness: "polite",
    key: `tab-bell:${tabId}`,
    // Several tabs ringing at once are one sentence.
    group: { noun: "background tab", verb: "rang the bell", name },
  });
}

/**
 * Announce the bell of the terminal the user is looking at (#9458): "Bell",
 * politely, with the same per-tab {@link BELL_ANNOUNCE_INTERVAL_MS} limit as a
 * background tab's bell. The caller passes it only in screen-reader mode
 * (`terminalBell.ts`'s `ringTerminalBell`).
 */
export function announceShownBell(tabId: string): void {
  if (!takeBellAnnouncement(tabId)) return;
  enqueueAnnouncement({ text: "Bell", politeness: "polite", key: `tab-bell:${tabId}` });
}

/** The slice of an xterm instance {@link watchTabActivity} needs. */
export interface ActivityTerminal {
  onWriteParsed(listener: () => void): { dispose(): void };
  onBell(listener: () => void): { dispose(): void };
}

/** What {@link watchTabActivity} reads of its terminal's tab, live. */
export interface ActivityTab {
  tabId: string;
  /** Whether the tab is shown right now. */
  isOnScreen: () => boolean;
  /** The tab's name, for the bell's announcement. */
  title: () => string | undefined;
  /**
   * Called on every bell, shown or not, after the tab's mark is reported: the
   * terminal's own visual bell and OS attention request (#8495, terminalBell.ts).
   */
  onBell?: (onScreen: boolean) => void;
}

/**
 * Report `terminal`'s output and bell for its tab while the tab is not shown.
 * Output in the first {@link OUTPUT_SETTLE_MS} after the call (the session's
 * start, a replayed scrollback) is ignored; a bell is never ignored.
 */
export function watchTabActivity(
  terminal: ActivityTerminal,
  { tabId, isOnScreen, title, onBell }: ActivityTab
): { dispose(): void } {
  const settledAt = clock.monotonic() + OUTPUT_SETTLE_MS;
  const output = terminal.onWriteParsed(() => {
    if (isOnScreen() || clock.monotonic() < settledAt) return;
    reportTabActivity(tabId, "output", { onScreen: false });
  });
  const bell = terminal.onBell(() => {
    const onScreen = isOnScreen();
    reportTabActivity(tabId, "bell", { onScreen, title: title() });
    onBell?.(onScreen);
  });
  return {
    dispose() {
      output.dispose();
      bell.dispose();
    },
  };
}

/** The tab was shown: its activity mark goes. */
export function markTabActivitySeen(tabId: string): void {
  useTabActivityStore.getState().clear(tabId);
}

/** The tab's terminal went away: forget its mark and its bell history. */
export function forgetTabActivity(tabId: string): void {
  useTabActivityStore.getState().clear(tabId);
  lastBellAnnounced.delete(tabId);
}

/**
 * The mark a tab draws for `activity`: an output mark only while the
 * "new output" setting is on (it defaults to on); a bell mark always.
 */
export function shownTabActivity(
  activity: TabActivity | undefined,
  outputMarkOn: boolean
): TabActivity | undefined {
  if (activity === "output" && !outputMarkOn) return undefined;
  return activity;
}

/** Whether the "new output" mark is on, from the `backgroundTabOutputMark` setting. */
export function outputMarkEnabled(setting: boolean | undefined): boolean {
  return setting !== false;
}

/**
 * Forget every mark and the bell history (test isolation).
 *
 * @internal Test-only hook; no production code calls it.
 */
export function resetTabActivityForTest(): void {
  useTabActivityStore.setState({ activity: {} });
  lastBellAnnounced.clear();
}
