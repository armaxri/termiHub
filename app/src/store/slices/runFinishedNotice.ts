/**
 * How every automation run says it ended (#8582), one rule for all kinds: a
 * step-by-step run or one that types keys, on one terminal or several,
 * started by hand or by a schedule.
 *
 * - **Finished cleanly**: quiet when the user watches it, that is every
 *   terminal it ran in is shown and termiHub's window has the focus; the
 *   terminal itself shows the result. Otherwise a short toast says it finished
 *   (design-system rule 4: what finishes off-screen gets a toast), with
 *   "Show <terminal>" when it ran in one terminal.
 * - **Failed** (or a stop that needs the user): the failure toast is the
 *   caller's; on top of it, a window in the background asks the OS for
 *   attention, informationally, the way the terminal bell does
 *   ({@link requestBellAttention}).
 */
import { toast } from "@/components/ui";
import {
  defaultAttentionWindow,
  requestBellAttention,
  type AttentionWindow,
} from "@/components/Terminal/terminalBell";
import { tf } from "@/i18n/catalog";
import { findLeafByTab } from "@/utils/panelTree";

import type { AppState } from "../appStore";
import { getComposedLayout } from "../layoutHelpers";
import { collapseWorkflowRunOutcome } from "./workflowRunToasts";

/** The window seam this module reads; the Tauri window by default, replaced in tests. */
let runWindow: AttentionWindow = defaultAttentionWindow;

/**
 * Whether the terminal tab `tabId` is on screen: the active tab of its panel,
 * in the tab group that is shown. A tab of another group, behind another tab,
 * or gone, is not.
 */
export function isTerminalOnScreen(state: AppState, tabId: string): boolean {
  try {
    const leaf = findLeafByTab(getComposedLayout(state).rootPanel, tabId);
    return leaf?.activeTabId === tabId;
  } catch {
    // No layout to look in (headless tests): nothing is shown.
    return false;
  }
}

/** Brings `tabId` to the front of its panel; `undefined` when it is not in the layout. */
export function terminalShower(get: () => AppState, tabId: string): (() => void) | undefined {
  const leafOf = () => {
    try {
      return findLeafByTab(getComposedLayout(get()).rootPanel, tabId);
    } catch {
      // No layout to look in (headless tests): nothing to show.
      return null;
    }
  };
  if (!leafOf()) return undefined;
  return () => {
    const leaf = leafOf();
    if (leaf) get().setActiveTab(tabId, leaf.id);
  };
}

/**
 * Whether the user watches a run in `tabIds`: every one of them is on screen
 * and termiHub's window has the focus.
 */
export function watchingRun(state: AppState, tabIds: readonly string[]): boolean {
  return (
    tabIds.length > 0 &&
    runWindow.isFocused() &&
    tabIds.every((tabId) => isTerminalOnScreen(state, tabId))
  );
}

/** What {@link noticeRunFinished} says about a run that finished cleanly. */
export interface RunFinishedNotice {
  /** The run's toast id: its progress toast, which this replaces or takes down. */
  id: string;
  /** Whether the user watched it ({@link watchingRun}). */
  watched: boolean;
  /** "Ran “Deploy” in Bash 2" / "Ran automation “Deploy” on 2 terminals". */
  title: string;
  /** The terminal it ran in and how to bring it to the front, for one terminal. */
  show?: { where: string; onClick: () => void };
}

/**
 * A run finished cleanly: take its progress toast down when the user watched
 * it, else say so in a toast that replaces the last clean outcome (#5675).
 */
export function noticeRunFinished({ id, watched, title, show }: RunFinishedNotice): void {
  if (watched) {
    toast.dismiss(id);
    return;
  }
  // toast-policy: background — the run's terminal is not on screen, or the window is not focused
  toast.success(title, {
    id,
    ...(show
      ? {
          action: {
            label: tf("automation.running.show", { tab: show.where }),
            testId: "automation-finished-show",
            onClick: show.onClick,
          },
        }
      : {}),
  });
  collapseWorkflowRunOutcome(id);
}

/** "Ran “Deploy” in Bash 2": a clean run on one terminal. */
export function ranInTerminal(name: string, where: string): string {
  return tf("automation.finished.ranIn", { name, tab: where });
}

/**
 * A run failed: when termiHub's window is in the background, ask the OS for
 * attention like the terminal bell does (rate-limited with it).
 */
export function noticeRunFailed(): void {
  requestBellAttention(runWindow);
}

/**
 * Replace the window seam (tests).
 *
 * @internal Test-only hook; no production code calls it.
 */
export function setRunWindowForTest(win: AttentionWindow | null): void {
  runWindow = win ?? defaultAttentionWindow;
}
