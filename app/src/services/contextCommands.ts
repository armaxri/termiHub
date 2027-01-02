import { stopAllServices } from "@/components/ServicesSidebar/servicesView";
import { showSidebarView } from "@/services/sidebarFocus";
import { dismissAllToasts, dismissableToastCount } from "@/components/ui/Toast/toastDismissAll";
import { focusActivePanelWhenShown } from "@/services/panelFocus";
import {
  hasClosedTab,
  peekClosedTab,
  reopenTabLabel,
  reopenUnavailableReason,
} from "@/utils/closedTabStack";
import { reopenLastClosedTab } from "@/utils/reopenTab";
import { useAppStore, getActiveTab } from "@/store/appStore";
import { currentWorkflowRunView } from "@/store/workflowRunBridge";
import { currentBroadcastView } from "@/store/broadcastBridge";
import { canMoveTabToWindow } from "@/components/Terminal/tabMenuCapabilities";
import { activeTerminalRun, stopRunningAutomation } from "@/utils/automationTabBadge";
import { collectWindowTabs } from "@/store/layoutHelpers";
import {
  getActivePanelId,
  getLayoutRenderTree,
  getActiveTabGroupId,
  getLayoutTabGroups,
} from "@/store/layoutSelectors";
import { currentSettingsView } from "@/store/settingsBridge";
import { getAllLeaves, findAdjacentLeaf, FocusDirection } from "@/utils/panelTree";
import {
  closeAfterProbe,
  closePanelGuarded,
  requestTabGroupCloseConfirm,
} from "@/utils/tabGroupCloseGuard";
import { mergePanel, moveTabToPanel, panelMergeTarget } from "@/utils/panelMove";
import { activeTabMoveSource } from "@/utils/tabGroupMove";
import {
  panelResizeTarget,
  requestEvenOutPanels,
  requestResizePanel,
  splitIds,
  type ResizeAxis,
} from "@/components/SplitView/evenPanels";
import { requestTabClose } from "@/utils/tabCloseFlow";
import { isPinned } from "@/utils/pinnedTabs";
import { settingsAskBeforeClose } from "@/utils/closeConfirm";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import type { MoveWindowTarget } from "@/types/window";
import { getCommandMarkTracker, NO_COMMAND_MARKS_REASON } from "@/services/commandMarks";
import { commandMarksWayOn } from "@/services/commandMarksWayOn";
import {
  DTR_PULSE_MS,
  isSerialTerminalTab,
  refreshSerialLineState,
  runSerialLineAction,
  toggleDtrAction,
  toggleRtsAction,
  useSerialLineStore,
} from "@/services/serialLine";
import {
  breakTargetOf,
  isTelnetTerminalTab,
  runSendBreak,
  runTelnetCommand,
  type BreakTab,
  type BreakTarget,
} from "@/services/sendBreak";
import { SERIAL_LINE_ENDINGS, switchLineEnding } from "@/services/serialLineEnding";
import { toggleLocalEcho } from "@/services/serialLocalEcho";
import type { SerialLineAction } from "@/types/generated/SerialLineAction";
import type { SerialLineState } from "@/types/generated/SerialLineState";
import {
  effectiveTerminalTextSize,
  resetTerminalTextSize,
  stepTerminalTextSize,
  terminalTextSizeStepOffReason,
} from "@/services/terminalTextSize";
import { quitApp } from "@/services/quitApp";
import { isMac } from "@/utils/platform";
import {
  EDITOR_COMMAND_ACTIONS,
  activeRevertUnavailableReason,
  hasActiveEditor,
  runOnActiveEditor,
} from "@/services/editorCommands";
import { REMOTE_DESKTOP_COMMANDS } from "@/services/remoteDesktopCommands";
import { canLockPasswords, isMasterPasswordStore, lockPasswordsNow } from "@/utils/credentialLock";

/**
 * A context-bound application command — one that acts on the currently-focused
 * panel or terminal rather than on global store state.
 *
 * Unlike the store-only commands surfaced directly in the command palette,
 * these need live context resolution (which panel is active, whether it holds a
 * terminal, how many tabs it has). Each command therefore reports whether it
 * has an applicable target right now via {@link ContextCommand.isAvailable} and
 * resolves that target at run time in {@link ContextCommand.run}.
 *
 * This registry is the single source of truth for the behaviour of these
 * actions: both the global keyboard handler ({@link useKeyboardShortcuts}) and
 * the command palette ({@link buildCommands}) run them from here, so a shortcut
 * and its palette entry can never drift apart.
 */
/**
 * How to get past a blocked command (#10258): what it does, "Open settings",
 * and the action. The palette runs it on Enter or a click on the blocked row.
 */
export interface CommandWayOn {
  /** What it does, short, in sentence case: "Open settings". */
  label: string;
  /** Go there. */
  run: () => void;
}

export interface ContextCommand {
  /**
   * Whether the command has an applicable target in the current context (e.g.
   * an adjacent panel to focus, a second tab to switch to, a focused terminal).
   * The palette uses this to disable the entry when it would be a no-op.
   */
  isAvailable: () => boolean;
  /** Execute the command against the currently-focused panel/terminal. */
  run: () => void;
  /**
   * Why the command has nothing to act on, shown on its palette row while it
   * is unavailable (#6478): "No tab open". A generic reason is used without it.
   */
  unavailableReason?: string;
  /**
   * A known fix while it is unavailable (#10258): Enter on its blocked palette
   * row runs it, and the row says so. Read only while unavailable.
   */
  wayOn?: CommandWayOn;
  /**
   * Whether the palette lists the command at all (#7141); it is left out
   * while this returns `false`. Listed always without it.
   */
  isShown?: () => boolean;
  /**
   * The key runs it even while it is unavailable (#9653): it answers in place
   * (the text size chip says "largest") or is a quiet no-op like the system's
   * own clipboard keys. Every other key-bound command says why it did nothing.
   */
  runsWhenUnavailableOnKey?: boolean;
  /**
   * What it acts on now, as its palette row's description (#10159): "Reopen
   * “build”". The row keeps its name for search and binding.
   */
  description?: string;
}

/** Resolve the active leaf panel from live store state, or null when none. */
function activeLeaf(): LeafPanel | null {
  const rootPanel = getLayoutRenderTree();
  const activePanelId = getActivePanelId();
  if (!activePanelId) return null;
  return getAllLeaves(rootPanel).find((p) => p.id === activePanelId) ?? null;
}

/** The active tab, but only when it is a terminal (find/clear apply). */
function activeTerminalTab(): TerminalTab | null {
  const tab = getActiveTab(useAppStore.getState());
  return tab && tab.contentType === "terminal" ? tab : null;
}

/** Whether the active terminal's shell has emitted OSC 133 command marks (#3415). */
function activeTerminalHasCommandMarks(): boolean {
  const tab = activeTerminalTab();
  return !!tab && (getCommandMarkTracker(tab.id)?.hasMarks() ?? false);
}

/**
 * Close the active tab through the close decision the tab X uses (#5189): an
 * unsaved tab prompts (#4410), a live session gets the live-session confirm,
 * a persistent session the background notice, and anything else (exited,
 * settings, clean editor) closes at once with a Reopen toast. The shortcut's
 * live-session prompt follows the `closeLiveSessionConfirm` choice (#5844).
 */
function closeActiveTab(): void {
  const panel = activeLeaf();
  if (!panel?.activeTabId) return;
  const tabId = panel.activeTabId;
  const activeTab = panel.tabs.find((t) => t.id === tabId);
  const state = useAppStore.getState();
  if (!activeTab) {
    state.closeTab(tabId, panel.id);
    return;
  }
  if (requestTabClose(activeTab, panel.id, "shortcut") === "generic-prompt") {
    state.setPendingShortcutCloseConfirm({
      kind: "tab",
      tabId,
      panelId: panel.id,
      label: activeTab.title,
      unsaved: true,
    });
  }
}

/** Pin the active tab, or unpin it when it is pinned (#7060). */
function toggleActiveTabPinned(): void {
  const panel = activeLeaf();
  const tab = panel?.tabs.find((t) => t.id === panel.activeTabId);
  if (tab) useAppStore.getState().setTabPinned(tab.id, !isPinned(tab));
}

/** Whether the active panel has more than one tab to cycle between. */
function hasMultipleTabs(): boolean {
  const panel = activeLeaf();
  return !!panel && panel.tabs.length >= 2;
}

/** Cycle the active panel's selection by `delta` tabs, wrapping around. */
function cycleTab(delta: 1 | -1): void {
  const panel = activeLeaf();
  if (!panel || panel.tabs.length < 2) return;
  const currentIdx = panel.tabs.findIndex((t) => t.id === panel.activeTabId);
  const nextIdx = (currentIdx + delta + panel.tabs.length) % panel.tabs.length;
  useAppStore.getState().setActiveTab(panel.tabs[nextIdx].id, panel.id);
}

/**
 * The active panel's tab that "Switch to tab `n`" selects (#6161): the `n`th,
 * and for 9 the last, as in a browser.
 */
function nthTab(n: number): TerminalTab | null {
  const panel = activeLeaf();
  if (!panel || panel.tabs.length === 0) return null;
  if (n === 9) return panel.tabs[panel.tabs.length - 1];
  return panel.tabs[n - 1] ?? null;
}

/** Select the active panel's {@link nthTab}. */
function switchToTab(n: number): void {
  const panel = activeLeaf();
  const tab = nthTab(n);
  if (panel && tab) useAppStore.getState().setActiveTab(tab.id, panel.id);
}

/** Why a context command has nothing to act on (#6478). */
const NO_TAB = "No tab open";
const ONE_TAB = "Only one tab open";
const NO_PANEL_THERE = "No panel on that side";
const NO_TERMINAL = "No terminal tab selected";
const ONE_GROUP = "Only one tab group";

/** "Switch to tab 1"…"9" (#6161). */
const SWITCH_TO_TAB_COMMANDS: Record<string, ContextCommand> = Object.fromEntries(
  Array.from({ length: 9 }, (_, i) => [
    `switch-to-tab-${i + 1}`,
    {
      isAvailable: () => nthTab(i + 1) !== null,
      run: () => switchToTab(i + 1),
      unavailableReason: NO_TAB,
    },
  ])
);

/** Whether there is a panel adjacent to the active one in `dir`. */
function canFocusPanel(dir: FocusDirection): boolean {
  const panel = activeLeaf();
  if (!panel) return false;
  return findAdjacentLeaf(getLayoutRenderTree(), panel.id, dir) !== null;
}

/** Move focus to the panel adjacent to the active one in `dir`. */
function focusPanel(dir: FocusDirection): void {
  const state = useAppStore.getState();
  const panel = activeLeaf();
  if (!panel) return;
  const target = findAdjacentLeaf(getLayoutRenderTree(), panel.id, dir);
  if (!target) return;
  state.setActivePanel(target.id);
  if (target.activeTabId) {
    window.dispatchEvent(
      new CustomEvent("termihub:focus-terminal", { detail: { tabId: target.activeTabId } })
    );
  }
  // An empty neighbour, or one showing a non-terminal tab, takes focus too
  // (#8592): its selected tab or its empty state's first next step.
  focusActivePanelWhenShown(target.id);
}

/** The active panel's active tab and the panel next to it in `dir`, when both exist. */
function moveTabTarget(dir: FocusDirection): { tabId: string; from: string; to: string } | null {
  const panel = activeLeaf();
  if (!panel?.activeTabId) return null;
  const target = findAdjacentLeaf(getLayoutRenderTree(), panel.id, dir);
  return target ? { tabId: panel.activeTabId, from: panel.id, to: target.id } : null;
}

/** Move the active tab into the panel next to it in `dir` (#6750). */
function moveActiveTabToPanel(dir: FocusDirection): void {
  const move = moveTabTarget(dir);
  if (move) moveTabToPanel(move.tabId, move.from, move.to);
}

/** Merge the active split into its neighbour, ending no session (#6750). */
function mergeActivePanel(): void {
  const panel = activeLeaf();
  if (panel) mergePanel(panel.id);
}

/** Move-tab-to-panel commands, one per direction (#6750). */
const MOVE_TAB_TO_PANEL_COMMANDS: Record<string, ContextCommand> = Object.fromEntries(
  (["left", "right", "up", "down"] as const).map((dir) => [
    `move-tab-to-panel-${dir}`,
    {
      isAvailable: () => moveTabTarget(dir) !== null,
      run: () => moveActiveTabToPanel(dir),
      unavailableReason: NO_PANEL_THERE,
    },
  ])
);

/** Clear the focused terminal (no-op when the active tab is not a terminal). */
function clearActiveTerminal(): void {
  dispatchToActiveTerminal("termihub:clear-terminal");
}

/** Reset the focused terminal's emulator (#8832); no-op when it is not a terminal. */
function resetActiveTerminal(): void {
  dispatchToActiveTerminal("termihub:reset-terminal");
}

/** Run `fn` with the active terminal tab's id; no-op when it is not a terminal. */
function withActiveTerminal(fn: (tabId: string) => void): void {
  const tab = activeTerminalTab();
  if (tab) fn(tab.id);
}

/**
 * Bigger / Smaller text of the focused terminal (#6754): off at the end of the
 * range with the tab menu's reason (#9652), "Already the largest text size,
 * 32 px", as well as without a terminal.
 */
function textSizeStepCommand(delta: 1 | -1): ContextCommand {
  const offReason = (): string | null => {
    const tab = activeTerminalTab();
    if (!tab) return NO_TERMINAL;
    return terminalTextSizeStepOffReason(delta, effectiveTerminalTextSize(tab.id));
  };
  return {
    isAvailable: () => offReason() === null,
    run: () => withActiveTerminal((id) => stepTerminalTextSize(id, delta)),
    // The key still steps at the limit: its size chip flashes "largest".
    runsWhenUnavailableOnKey: true,
    get unavailableReason() {
      return offReason() ?? undefined;
    },
  };
}

/**
 * Open the focused terminal's search bar, or focus its field when it is
 * already open (#9457), the way every find bar answers its find key.
 */
function findInActiveTerminal(): void {
  const tab = activeTerminalTab();
  if (!tab) return;
  useAppStore.getState().openTerminalSearch(tab.id);
}

/**
 * Find next / previous in the focused terminal (#9864): steps the open find
 * bar's query and leaves focus in the terminal; a closed bar opens instead,
 * restoring the last query, so the next press steps it.
 */
function stepActiveTerminalSearch(direction: "next" | "previous"): void {
  const tab = activeTerminalTab();
  if (!tab) return;
  const state = useAppStore.getState();
  if (!state.terminalSearchVisible[tab.id]) {
    state.openTerminalSearch(tab.id);
    return;
  }
  dispatchToActiveTerminal(`termihub:find-${direction}-in-terminal`);
}

/**
 * Dispatch a terminal command event for the active terminal tab. The
 * {@link TerminalCommandBridge} (rendered inside the terminal registry provider)
 * listens and calls the matching registry method, so palette/keyboard callers
 * outside that provider reach the exact handler the focused-terminal shortcut
 * uses. No-op when the active tab is not a terminal.
 */
function dispatchToActiveTerminal(eventName: string): void {
  const tab = activeTerminalTab();
  if (!tab) return;
  window.dispatchEvent(new CustomEvent(eventName, { detail: { tabId: tab.id } }));
}

/**
 * The active tab and its panel when the window hand-off can carry it: any tab
 * the tab menu offers "Move to new window" for ({@link canMoveTabToWindow},
 * #8734), not only terminals.
 */
function activeMovableTab(): { tab: TerminalTab; panelId: string } | null {
  const panel = activeLeaf();
  const tab = panel?.tabs.find((t) => t.id === panel.activeTabId);
  return panel && tab && canMoveTabToWindow(tab) ? { tab, panelId: panel.id } : null;
}

/** Whether the active tab can move to another window (#9476). */
export function canMoveActiveTabToWindow(): boolean {
  return activeMovableTab() !== null;
}

/**
 * Move the active tab to `target`, a new or an existing window (#1901,
 * #9476), through the same `moveTabToWindow` hand-off as the tab menu's "Move
 * tab to window ▸", so the live session moves with it.
 */
export function moveActiveTabToWindow(target: MoveWindowTarget): void {
  const movable = activeMovableTab();
  if (!movable) return;
  void useAppStore.getState().moveTabToWindow(movable.tab.id, movable.panelId, target);
}

/** Tear the active tab out into a brand-new window (#1901). */
function moveActiveTabToNewWindow(): void {
  moveActiveTabToWindow({ kind: "new" });
}

/** Broadcasting can stop, or start from the active terminal (#8734). */
function canToggleBroadcast(): boolean {
  return currentBroadcastView().active || activeTerminalTab() !== null;
}

/** Whether the active panel is one of several, so closing it leaves a layout. */
function canCloseActivePanel(): boolean {
  const panel = activeLeaf();
  return !!panel && getAllLeaves(getLayoutRenderTree()).length > 1;
}

/**
 * Close the active split panel (#5779) through the guard the toolbar's Close
 * panel button uses: live sessions or unsaved editors are confirmed first.
 */
function closeActivePanel(): void {
  const panel = activeLeaf();
  if (!panel || !canCloseActivePanel()) return;
  closePanelGuarded(panel.id);
}

/**
 * Even out every split of the active tab group (#7062): each panel of a split
 * gets the same share of it. The live split groups apply and persist it.
 */
function evenOutPanels(): void {
  const root = getLayoutRenderTree();
  if (getAllLeaves(root).length < 2) return;
  requestEvenOutPanels(splitIds(root));
}

/** The split a resize of the active panel along `axis` changes (#8865). */
function activeResizeTarget(axis: ResizeAxis) {
  return panelResizeTarget(getLayoutRenderTree(), getActivePanelId(), axis);
}

/**
 * Grow or shrink the active panel along `axis` by one step (#8865): its
 * innermost split along that axis applies it to the live group, which persists
 * it like a divider drag or Even out panels.
 */
function resizeActivePanel(axis: ResizeAxis, grow: boolean): void {
  const target = activeResizeTarget(axis);
  if (target) requestResizePanel(target, grow);
}

/** The four keyboard resize commands (#8865), keyed by action. */
const RESIZE_PANEL_COMMANDS: Record<string, ContextCommand> = Object.fromEntries(
  (["width", "height"] as const).flatMap((axis) =>
    ([true, false] as const).map((grow) => [
      `${grow ? "grow" : "shrink"}-panel-${axis}`,
      {
        isAvailable: () => activeResizeTarget(axis) !== null,
        run: () => resizeActivePanel(axis, grow),
        unavailableReason:
          axis === "width" ? "No panel beside it to give space" : "No panel above or below it",
      },
    ])
  )
);

/**
 * Window event the terminal view listens for to toggle session output logging
 * of the active terminal (#5779). The logging state lives in the terminal view,
 * so the shortcut and the palette reach it through this event.
 */
export const TOGGLE_SESSION_LOGGING_EVENT = "termihub:toggle-session-logging";

/** Window event the terminal view listens for to open the run picker (#5779). */
export const OPEN_RUN_AUTOMATION_EVENT = "termihub:open-run-automation";

/**
 * Run automation…, as the "…" menu row does it: stop the running automation the
 * toolbar chip names — a playback that types keys, or the step-by-step run in the
 * active terminal (#8581) — otherwise open the run picker.
 */
function runOrStopAutomation(): void {
  const state = useAppStore.getState();
  const run = activeTerminalRun(
    state.macroPlayback,
    currentWorkflowRunView().runs,
    getActiveTab(state)?.id
  );
  if (run) {
    stopRunningAutomation(state, run.stop);
    return;
  }
  openRunPicker();
}

/** What the run picker opens on (#5779, #7159). */
export interface OpenRunPickerDetail {
  /** One automation to run; omitted = pick from all of them. */
  automationId?: string;
  /**
   * Opened from this terminal tab's menu (#7159): the tab was made active, and
   * the picker starts on "This terminal" rather than the last choice.
   */
  tabId?: string;
  /**
   * Run again… of a run from the History (#9303): the picker starts on "Pick
   * terminals…" with these checked, the terminal the run went to, rather than
   * the last choice. As the failure toast's Run again… does (#8583).
   */
  targetTabIds?: string[];
}

/**
 * Open the run picker on one automation, or on all of them to pick from;
 * aimed at the terminal `tabId` whose menu opened it, or on the terminals
 * `targetTabIds` a run went to.
 */
export function openRunPicker(
  automationId?: string,
  tabId?: string,
  targetTabIds?: readonly string[]
): void {
  const detail: OpenRunPickerDetail = {
    automationId,
    tabId,
    ...(targetTabIds?.length ? { targetTabIds: [...targetTabIds] } : {}),
  };
  window.dispatchEvent(new CustomEvent(OPEN_RUN_AUTOMATION_EVENT, { detail }));
}

/**
 * Whether more than one tab group exists, so a tab-group nav/close action has an
 * applicable target (a lone group cannot be cycled past or closed).
 */
function hasMultipleTabGroups(): boolean {
  return getLayoutTabGroups().length >= 2;
}

/**
 * Close the active tab group, confirming first when it would end live sessions
 * or lose unsaved edits, and otherwise asking for the bare group close when the
 * `closeLiveSessionConfirm` choice asks for shortcut closes (#5844).
 */
function closeActiveTabGroup(): void {
  const groups = getLayoutTabGroups();
  if (groups.length <= 1) return;
  const activeTabGroupId = getActiveTabGroupId();
  const activeGroup = groups.find((g) => g.id === activeTabGroupId);
  const tabs = activeGroup ? getAllLeaves(activeGroup.rootPanel).flatMap((leaf) => leaf.tabs) : [];
  // A local shell without OSC 133 marks is asked of the foreground probe first (#6804).
  closeAfterProbe(tabs, "shortcut", (probed, waited) => {
    if (waited && !getLayoutTabGroups().some((g) => g.id === activeTabGroupId)) return;
    // A group holding live sessions or unsaved editors gets the count-aware group
    // confirm, the same one the chip X raises.
    if (requestTabGroupCloseConfirm(activeTabGroupId, "shortcut", probed)) return;
    const state = useAppStore.getState();
    // Nothing in the group holds a session the guard above would ask about, so
    // nothing runs there: the "running" choice does not ask (#6751).
    const confirmEnabled = settingsAskBeforeClose(currentSettingsView(), "shortcut", "idle");
    if (confirmEnabled) {
      state.setPendingShortcutCloseConfirm({
        kind: "tab-group",
        tabGroupId: activeTabGroupId,
        label: activeGroup?.name ?? "this tab group",
      });
    } else {
      state.closeTabGroup(activeTabGroupId);
    }
  });
}

/** Continue the automation that waits in the active terminal, else the one that waits longest. */
function continueWaitingAutomation(): void {
  const { automationWaits, continueAutomationWait } = useAppStore.getState();
  const tabId = activeTerminalTab()?.id;
  const wait = automationWaits.find((w) => w.tabId === tabId) ?? automationWaits[0];
  if (wait) continueAutomationWait(wait.runId);
}

/** Cycle the active tab group selection by `delta` groups, wrapping around. */
function cycleTabGroup(delta: 1 | -1): void {
  const groups = getLayoutTabGroups();
  if (groups.length <= 1) return;
  const activeId = getActiveTabGroupId();
  const idx = groups.findIndex((g) => g.id === activeId);
  const nextIdx = (idx + delta + groups.length) % groups.length;
  useAppStore.getState().setActiveTabGroup(groups[nextIdx].id);
}

// ── Serial line control (#6753) ───────────────────────────────────────────

/** The active tab when it is a connected, direct serial terminal. */
function activeSerialTab(): (TerminalTab & { sessionId: string }) | null {
  const tab = getActiveTab(useAppStore.getState());
  return isSerialTerminalTab(tab) ? tab : null;
}

/** Whether RTS of the active serial tab can be set by hand. */
function activeSerialRtsSettable(): boolean {
  const tab = activeSerialTab();
  if (!tab) return false;
  return !useSerialLineStore.getState().states[tab.sessionId]?.rtsFlowControlled;
}

/**
 * Run a line action, built from the shown levels, on the active serial tab.
 * The levels are read first when no menu has shown them yet.
 */
async function runOnActiveSerialTab(
  build: (state: SerialLineState | undefined) => SerialLineAction
): Promise<void> {
  const tab = activeSerialTab();
  if (!tab) return;
  const states = () => useSerialLineStore.getState().states;
  if (!states()[tab.sessionId]) await refreshSerialLineState(tab.sessionId);
  await runSerialLineAction(tab, build(states()[tab.sessionId]));
}

/** The active tab when it can send telnet commands, as a {@link BreakTab}. */
function activeTelnetTab(): BreakTab | null {
  const tab = getActiveTab(useAppStore.getState());
  return isTelnetTerminalTab(tab) ? { id: tab.id, sessionId: tab.sessionId } : null;
}

/** The active tab's break target: its serial line or telnet connection. */
function activeBreakTarget(): BreakTarget | null {
  return breakTargetOf(getActiveTab(useAppStore.getState()));
}

const NO_SERIAL = "No serial tab selected";

const SERIAL_LINE_COMMANDS: Record<string, ContextCommand> = {
  // One Send break for serial and telnet tabs (#9546).
  "serial-send-break": {
    isAvailable: () => activeBreakTarget() !== null,
    run: () => {
      const target = activeBreakTarget();
      if (target) void runSendBreak(target);
    },
    unavailableReason: "No serial or telnet tab selected",
  },
  // A telnet tab's Are You There (#9570), on the same path as its break.
  "telnet-are-you-there": {
    isAvailable: () => activeTelnetTab() !== null,
    run: () => {
      const tab = activeTelnetTab();
      if (tab) void runTelnetCommand(tab, "areYouThere");
    },
    unavailableReason: "No telnet tab selected",
  },
  "serial-toggle-dtr": {
    isAvailable: () => activeSerialTab() !== null,
    run: () => void runOnActiveSerialTab(toggleDtrAction),
    unavailableReason: NO_SERIAL,
  },
  "serial-toggle-rts": {
    isAvailable: activeSerialRtsSettable,
    run: () => void runOnActiveSerialTab(toggleRtsAction),
    unavailableReason: "No serial tab whose RTS can be set",
  },
  "serial-pulse-dtr": {
    isAvailable: () => activeSerialTab() !== null,
    run: () => void runOnActiveSerialTab(() => ({ kind: "pulseDtr", durationMs: DTR_PULSE_MS })),
    unavailableReason: NO_SERIAL,
  },
  // Local echo and line ending (#7110), as the serial menu sets them.
  "serial-toggle-local-echo": {
    isAvailable: () => activeSerialTab() !== null,
    run: () => {
      const tab = activeSerialTab();
      if (tab) toggleLocalEcho(tab.id);
    },
    unavailableReason: NO_SERIAL,
  },
  ...Object.fromEntries(
    SERIAL_LINE_ENDINGS.map((ending): [string, ContextCommand] => [
      `serial-line-ending-${ending}`,
      {
        isAvailable: () => activeSerialTab() !== null,
        run: () => {
          const tab = activeSerialTab();
          if (tab) switchLineEnding(tab.id, ending);
        },
        unavailableReason: NO_SERIAL,
      },
    ])
  ),
};

/**
 * The file editor's commands (#8666): listed while a file editor tab is active,
 * run on its editor, the same as the editor's keys and context menu.
 */
const EDITOR_COMMANDS: Record<string, ContextCommand> = {
  ...Object.fromEntries(
    EDITOR_COMMAND_ACTIONS.map((action) => [
      action,
      {
        isShown: hasActiveEditor,
        isAvailable: hasActiveEditor,
        run: () => runOnActiveEditor(action),
      },
    ])
  ),
  // Revert to saved (#9233) runs only while the editor has unsaved edits and
  // can read its file; its palette row says why not.
  "editor-revert": {
    isShown: hasActiveEditor,
    isAvailable: () => activeRevertUnavailableReason() === null,
    run: () => runOnActiveEditor("editor-revert"),
    get unavailableReason() {
      return activeRevertUnavailableReason() ?? undefined;
    },
  },
};

/**
 * Registry of context-bound commands, keyed by keybinding action id. Consumed by
 * both the keyboard handler and the command palette so the two never diverge.
 */
export const CONTEXT_COMMANDS: Record<string, ContextCommand> = {
  "close-tab": {
    isAvailable: () => !!activeLeaf()?.activeTabId,
    run: closeActiveTab,
    unavailableReason: NO_TAB,
  },
  "next-tab": { isAvailable: hasMultipleTabs, run: () => cycleTab(1), unavailableReason: ONE_TAB },
  ...SWITCH_TO_TAB_COMMANDS,
  // Reopen the newest closed tab (#6161), without its startup command (#6065).
  // Like the empty panel's button (#10159): it names the tab that comes back,
  // and is unavailable, with the reason, while that tab cannot come back. Its
  // key still runs then: it says so, and the next press takes the one before.
  "reopen-closed-tab": {
    isAvailable: () => {
      const newest = peekClosedTab();
      return newest !== null && reopenUnavailableReason(newest) === null;
    },
    run: () => void reopenLastClosedTab(),
    get unavailableReason() {
      return reopenUnavailableReason(peekClosedTab()) ?? "No closed tab to reopen";
    },
    get runsWhenUnavailableOnKey() {
      return hasClosedTab();
    },
    get description() {
      const newest = peekClosedTab();
      return newest ? reopenTabLabel(newest.title) : undefined;
    },
  },
  "prev-tab": { isAvailable: hasMultipleTabs, run: () => cycleTab(-1), unavailableReason: ONE_TAB },
  // Pin or unpin the active tab (#7060), as the tab menu does.
  "toggle-pin-tab": {
    isAvailable: () => !!activeLeaf()?.activeTabId,
    run: toggleActiveTabPinned,
    unavailableReason: NO_TAB,
  },
  "focus-up": {
    isAvailable: () => canFocusPanel("up"),
    run: () => focusPanel("up"),
    unavailableReason: NO_PANEL_THERE,
  },
  "focus-down": {
    isAvailable: () => canFocusPanel("down"),
    run: () => focusPanel("down"),
    unavailableReason: NO_PANEL_THERE,
  },
  "focus-left": {
    isAvailable: () => canFocusPanel("left"),
    run: () => focusPanel("left"),
    unavailableReason: NO_PANEL_THERE,
  },
  "focus-right": {
    isAvailable: () => canFocusPanel("right"),
    run: () => focusPanel("right"),
    unavailableReason: NO_PANEL_THERE,
  },
  ...MOVE_TAB_TO_PANEL_COMMANDS,
  "merge-panel": {
    isAvailable: () => {
      const panel = activeLeaf();
      return !!panel && panelMergeTarget(panel.id) !== null;
    },
    run: mergeActivePanel,
    unavailableReason: "Only one panel open",
  },
  "even-out-panels": {
    isAvailable: canCloseActivePanel,
    run: evenOutPanels,
    unavailableReason: "Only one panel open",
  },
  ...RESIZE_PANEL_COMMANDS,
  "clear-terminal": {
    isAvailable: () => activeTerminalTab() !== null,
    run: clearActiveTerminal,
    unavailableReason: NO_TERMINAL,
  },
  "reset-terminal": {
    isAvailable: () => activeTerminalTab() !== null,
    run: resetActiveTerminal,
    unavailableReason: NO_TERMINAL,
  },
  "find-in-terminal": {
    isAvailable: () => activeTerminalTab() !== null,
    run: findInActiveTerminal,
    unavailableReason: NO_TERMINAL,
  },
  "find-next-in-terminal": {
    isAvailable: () => activeTerminalTab() !== null,
    run: () => stepActiveTerminalSearch("next"),
    unavailableReason: NO_TERMINAL,
  },
  "find-previous-in-terminal": {
    isAvailable: () => activeTerminalTab() !== null,
    run: () => stepActiveTerminalSearch("previous"),
    unavailableReason: NO_TERMINAL,
  },
  // Session-only text size of the focused terminal (#6754).
  "increase-terminal-text": textSizeStepCommand(1),
  "decrease-terminal-text": textSizeStepCommand(-1),
  "reset-terminal-text": {
    isAvailable: () => activeTerminalTab() !== null,
    run: () => withActiveTerminal(resetTerminalTextSize),
    unavailableReason: NO_TERMINAL,
  },
  // Clipboard actions delegate to the focused terminal via the command bridge
  // (copy the current selection, paste the clipboard, select the whole buffer),
  // driving the same registry handlers the Cmd/Ctrl shortcuts use. Each is a safe
  // no-op when it has no work to do (e.g. copy with no selection), matching the
  // shortcut's own guarding.
  copy: {
    isAvailable: () => activeTerminalTab() !== null,
    run: () => dispatchToActiveTerminal("termihub:copy-selection"),
    unavailableReason: NO_TERMINAL,
    runsWhenUnavailableOnKey: true,
  },
  paste: {
    isAvailable: () => activeTerminalTab() !== null,
    run: () => dispatchToActiveTerminal("termihub:paste"),
    unavailableReason: NO_TERMINAL,
    runsWhenUnavailableOnKey: true,
  },
  "select-all": {
    isAvailable: () => activeTerminalTab() !== null,
    run: () => dispatchToActiveTerminal("termihub:select-all"),
    unavailableReason: NO_TERMINAL,
    runsWhenUnavailableOnKey: true,
  },
  // OSC 133 command marks (#3415): available only once the focused terminal's
  // shell has emitted command marks, so the palette greys them out otherwise,
  // with the terminal menu's reason (#10102) and the shell hook as the way on
  // (#10258).
  "jump-prev-prompt": {
    isAvailable: activeTerminalHasCommandMarks,
    run: () => dispatchToActiveTerminal("termihub:jump-prev-prompt"),
    unavailableReason: NO_COMMAND_MARKS_REASON,
    get wayOn() {
      return commandMarksWayOn(activeTerminalTab());
    },
  },
  "jump-next-prompt": {
    isAvailable: activeTerminalHasCommandMarks,
    run: () => dispatchToActiveTerminal("termihub:jump-next-prompt"),
    unavailableReason: NO_COMMAND_MARKS_REASON,
    get wayOn() {
      return commandMarksWayOn(activeTerminalTab());
    },
  },
  "select-last-command-output": {
    isAvailable: activeTerminalHasCommandMarks,
    run: () => dispatchToActiveTerminal("termihub:select-last-command-output"),
    unavailableReason: NO_COMMAND_MARKS_REASON,
    get wayOn() {
      return commandMarksWayOn(activeTerminalTab());
    },
  },
  "copy-last-command-output": {
    isAvailable: activeTerminalHasCommandMarks,
    run: () => dispatchToActiveTerminal("termihub:copy-last-command-output"),
    unavailableReason: NO_COMMAND_MARKS_REASON,
    get wayOn() {
      return commandMarksWayOn(activeTerminalTab());
    },
  },
  // The "Latest output" pill's action (#6752), handled by the tab's pill.
  "scroll-to-latest-output": {
    isAvailable: () => activeTerminalTab() !== null,
    run: () => dispatchToActiveTerminal("termihub:scroll-to-latest-output"),
    unavailableReason: NO_TERMINAL,
  },
  "move-tab-to-new-window": {
    isAvailable: () => activeMovableTab() !== null,
    run: moveActiveTabToNewWindow,
    unavailableReason: "This tab can't move to another window",
  },
  // Stop, or start at the last scope; a custom one opens the scope dialog (#8734).
  "toggle-broadcast": {
    isAvailable: canToggleBroadcast,
    run: () => useAppStore.getState().toggleBroadcast(),
    unavailableReason: NO_TERMINAL,
  },
  "close-panel": {
    isAvailable: canCloseActivePanel,
    run: closeActivePanel,
    unavailableReason: "Only one panel open",
  },
  "toggle-session-logging": {
    isAvailable: () => !!activeTerminalTab()?.sessionId,
    run: () => {
      if (!activeTerminalTab()?.sessionId) return;
      window.dispatchEvent(new CustomEvent(TOGGLE_SESSION_LOGGING_EVENT));
    },
    unavailableReason: "No terminal session selected",
  },
  "continue-automation": {
    isAvailable: () => useAppStore.getState().automationWaits.length > 0,
    run: continueWaitingAutomation,
    unavailableReason: "No automation is waiting",
  },
  "play-macro": { isAvailable: () => true, run: runOrStopAutomation },
  // Windows/Linux (#7187): macOS quits from its app menu (Cmd+Q).
  "quit-app": { isShown: () => !isMac(), isAvailable: () => true, run: quitApp },
  // The Services (#6028, slice 6).
  "show-services": { isAvailable: () => true, run: () => showSidebarView("services") },
  "stop-all-services": { isAvailable: () => true, run: stopAllServices },
  // Every toast but the loading ones; all stay in Recent notifications (#9499).
  "dismiss-all-notifications": {
    isAvailable: () => dismissableToastCount() > 0,
    run: () => void dismissAllToasts(),
    unavailableReason: "No notifications to dismiss",
    // A notice saying there are no notices would be one to dismiss.
    runsWhenUnavailableOnKey: true,
  },
  // Master password mode only (#7141): the other stores have no lock.
  "lock-passwords": {
    isShown: () => isMasterPasswordStore(useAppStore.getState().credentialStoreStatus),
    isAvailable: () => canLockPasswords(useAppStore.getState().credentialStoreStatus),
    run: () => {
      if (!canLockPasswords(useAppStore.getState().credentialStoreStatus)) return;
      void lockPasswordsNow();
    },
    unavailableReason: "Saved passwords are locked",
  },
  ...SERIAL_LINE_COMMANDS,
  // The palette on its open tabs, from any panel or tab group (#7930).
  "go-to-tab": {
    isAvailable: () => collectWindowTabs(useAppStore.getState()).length > 0,
    run: () => useAppStore.getState().openGoToTab(),
    unavailableReason: "No tab open",
  },
  "close-tab-group": {
    isAvailable: hasMultipleTabGroups,
    run: closeActiveTabGroup,
    unavailableReason: ONE_GROUP,
  },
  // The palette on the groups the active tab can move to (#9418).
  "move-tab-to-tab-group": {
    isAvailable: () => activeTabMoveSource() !== null,
    run: () => {
      if (activeTabMoveSource()) useAppStore.getState().openMoveTabToGroup();
    },
    unavailableReason: NO_TAB,
  },
  "next-tab-group": {
    isAvailable: hasMultipleTabGroups,
    run: () => cycleTabGroup(1),
    unavailableReason: ONE_GROUP,
  },
  "prev-tab-group": {
    isAvailable: hasMultipleTabGroups,
    run: () => cycleTabGroup(-1),
    unavailableReason: ONE_GROUP,
  },
  ...EDITOR_COMMANDS,
  // The remote desktop toolbar's actions (#9545).
  ...REMOTE_DESKTOP_COMMANDS,
};
