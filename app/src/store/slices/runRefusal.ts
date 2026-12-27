/**
 * The one "can't run here" refusal (#9029). A run started on a terminal that
 * cannot take input — a typed-keys run, a step-by-step run, on one terminal or
 * many, and the run picker's hint — says the terminal's state in its tab
 * mark's words (#8641: "Reconnecting", "Taken over by Window 2", "Session
 * lost", …) and offers that state's action: the tab menus' Reconnect, Restart
 * or Start new shell, the take-over overlay's Reclaim, or Show for a terminal
 * that is on its way back. Every refusal also offers Run on… for another
 * terminal: the action when the terminal offers none, else the link under the
 * description (#9123), never the decline slot.
 */
import { toast } from "@/components/ui";
import type { ToastAction } from "@/components/ui/Toast/toast";
import { t, tf } from "@/i18n/catalog";
import { getTerminalWiper } from "@/services/macroPlayback";
import { STATUS_LABELS } from "@/components/Terminal/tabStatusIcons";
import {
  sessionMenuActionFor,
  sessionMenuActionLabel,
  runSessionMenuActionWith,
  type SessionMenuAction,
} from "@/components/Terminal/terminalTabMenuItems";
import { windowEvictedTabNames } from "@/utils/tabOwnership";
import {
  deriveTabStatus,
  deriveTabStatusLabel,
  terminalConnectPhase,
  type TabStatusMaps,
} from "@/utils/tabStatus";
import { connectionStateWord } from "@/utils/connectionStateCopy";
import type { TerminalTab } from "@/types/terminal";

import type { AppState } from "../appStore";
import { collectLiveTabs } from "../layoutHelpers";
import {
  currentSessionView,
  effectiveConnectingMap,
  effectiveDisconnectErrorMap,
  effectiveEvictedMap,
  effectiveExitedMap,
  effectivePluginExit,
  effectiveReconnectingMap,
  effectiveWaitingForDeviceMap,
} from "../sessionBridge";
import { filterConnectedTerminalTabIds } from "../tabQueries";
import { RUN_AUTOMATION_AGAIN_EVENT, type AutomationEventDetail } from "./automationRunActions";
import { terminalShower } from "./runFinishedNotice";

/** What a refused terminal offers: a session action, Reclaim, or Show. */
export type RunRefusalAction = SessionMenuAction | "reclaim" | "show";

/** Why one terminal cannot take a run's input. */
export interface TerminalRunBlock {
  tabId: string;
  /** The terminal's title ("Terminal" when it has none). */
  title: string;
  /** Its state, in its tab mark's words ("Reconnecting"). */
  word: string;
  /** What gets it back, or `null` when nothing in the tab does. */
  action: RunRefusalAction | null;
}

/**
 * The status maps a terminal tab's mark derives from, read from the store
 * outside React (the same sources as `useTerminalTabStatusMaps`, without the
 * first-prompt wait: a starting shell takes input).
 */
function terminalStatusMaps(state: AppState): TabStatusMaps {
  const view = currentSessionView();
  const sessionLost: Record<string, boolean> = {};
  const pluginExits: NonNullable<TabStatusMaps["terminalPluginExits"]> = {};
  for (const [tabId, life] of Object.entries(view)) {
    if (life.status === "sessionLost") sessionLost[tabId] = true;
    const exit = effectivePluginExit(life);
    if (exit) pluginExits[tabId] = exit.kind;
  }
  return {
    terminalConnecting: effectiveConnectingMap(view),
    terminalReconnectingTabs: effectiveReconnectingMap(view),
    terminalSpawnErrors: state.terminalSpawnErrors,
    terminalDisconnectErrors: effectiveDisconnectErrorMap(view),
    terminalExitedTabs: effectiveExitedMap(view),
    terminalSessionLost: sessionLost,
    terminalEvicted: effectiveEvictedMap(view),
    terminalPluginExits: pluginExits,
    terminalWindowEvicted: windowEvictedTabNames({
      // The tabs' own sessions, as the connected-terminal guard reads them.
      tabContent: Object.fromEntries(collectLiveTabs(state).map((t) => [t.id, t])),
      sessionOwners: state.sessionOwners,
      windowLabel: state.windowLabel,
      movingSessionIds: state.movingSessionIds,
    }),
    terminalAutoRetryCount: state.terminalAutoRetryCount,
    terminalWaitingForAgent: state.terminalWaitingForAgent,
    terminalWaitingForDevice: effectiveWaitingForDeviceMap(view),
    terminalReattaching: state.terminalReattaching,
  };
}

/**
 * Why `tabId` cannot take a run's input, or `null` when it can: the same
 * connected-terminal guard every run uses ({@link filterConnectedTerminalTabIds}),
 * explained in the tab mark's words.
 */
export function terminalRunBlock(state: AppState, tabId: string): TerminalRunBlock | null {
  if (filterConnectedTerminalTabIds(state, [tabId]).length > 0) return null;
  const tab: TerminalTab | undefined = collectLiveTabs(state).find((t) => t.id === tabId);
  const title = tab?.title || "Terminal";
  if (!tab || tab.contentType !== "terminal") {
    return { tabId, title, word: connectionStateWord("notConnected"), action: null };
  }
  const maps = terminalStatusMaps(state);
  const status = deriveTabStatus(maps, tabId);
  if (status === "connected" || status === "starting") {
    // The guard refused a tab its mark calls live: no session to type into yet.
    return { tabId, title, word: connectionStateWord("notConnected"), action: "show" };
  }
  const word = deriveTabStatusLabel(maps, tabId) ?? STATUS_LABELS[status];
  if (status === "evicted") return { tabId, title, word, action: "reclaim" };
  if (status === "connecting" || status === "waiting") {
    return { tabId, title, word, action: "show" };
  }
  const action = sessionMenuActionFor(tab, status, !!maps.terminalSessionLost?.[tabId]);
  return { tabId, title, word, action: action ?? "show" };
}

/**
 * Whether `tabId` is on its way back on its own (#9030): its tab mark says it
 * is reconnecting, retrying, restoring its session or waiting for its agent
 * or its serial device (#9390),
 * so a run that failed because the link dropped says a reconnect is in
 * progress rather than "Connect the terminal again".
 */
export function terminalReconnecting(state: AppState, tabId: string): boolean {
  const maps = terminalStatusMaps(state);
  const status = deriveTabStatus(maps, tabId);
  if (status === "waiting") return true;
  if (status !== "connecting") return false;
  const phase = terminalConnectPhase(maps, tabId);
  return phase === null ? !!maps.terminalReconnectingTabs[tabId] : phase !== "connecting";
}

/**
 * "Bash 2 is not connected: Reconnecting." — the refusal's reason, and the run
 * picker's hint with `subject` "This terminal".
 */
export function runBlockReason(block: TerminalRunBlock, subject: string = block.title): string {
  return tf("automation.refused.reason", { subject, state: block.word });
}

/** Reclaim a terminal's session, as its take-over overlay's Reclaim does (#3368). */
async function reclaimTab(get: () => AppState, tabId: string): Promise<void> {
  const state = get();
  const sessionId = collectLiveTabs(state).find((t) => t.id === tabId)?.sessionId ?? null;
  if (sessionId && state.isSessionWindowEvicted(sessionId)) {
    await state.reclaimWindowSession(sessionId);
    return;
  }
  // The repaint replays the prompt line: erase it first, as the overlay does.
  getTerminalWiper()?.(tabId);
  await state.reclaimSession(tabId);
}

/** The button of a refused terminal's action, or none. */
function blockAction(get: () => AppState, block: TerminalRunBlock): ToastAction | undefined {
  const show = terminalShower(get, block.tabId);
  switch (block.action) {
    case null:
      return undefined;
    case "show":
      return show
        ? {
            label: tf("automation.refused.show", { title: block.title }),
            testId: "automation-refused-show",
            onClick: show,
          }
        : undefined;
    case "reclaim":
      return {
        label: t("terminal.evicted.reclaim"),
        testId: "automation-refused-reclaim",
        onClick: () => {
          show?.();
          void reclaimTab(get, block.tabId);
        },
      };
    default: {
      const action = block.action;
      return {
        label: sessionMenuActionLabel(action),
        testId: "automation-refused-session-action",
        onClick: () => {
          show?.();
          runSessionMenuActionWith(get(), block.tabId, action);
        },
      };
    }
  }
}

/** Run on…: the run picker for the automation, to choose another terminal. */
function runOnAction(automationId: string): ToastAction {
  return {
    label: t("automation.refused.runOn"),
    testId: "automation-refused-run-on",
    onClick: () => {
      const detail: AutomationEventDetail = { automationId };
      window.dispatchEvent(new CustomEvent(RUN_AUTOMATION_AGAIN_EVENT, { detail }));
    },
  };
}

/** The automation a refused run was for. */
export interface RefusedRun {
  id: string;
  name: string;
}

/**
 * Refuse a run none of whose `requested` terminals can take input (#9029):
 * one failure toast naming the state of the terminal (or of each terminal,
 * behind Details) and offering its action and Run on….
 */
export function refuseRun(get: () => AppState, run: RefusedRun, requested: string[]): void {
  const state = get();
  const blocks = requested
    .map((id) => terminalRunBlock(state, id))
    .filter((b): b is TerminalRunBlock => b !== null);
  const title = tf("automation.refused.title", { name: run.name });
  const runOn = runOnAction(run.id);
  if (blocks.length === 1 && requested.length === 1) {
    const [block] = blocks;
    const action = blockAction(get, block);
    toast.failure({
      title,
      reason: runBlockReason(block),
      testId: "automation-refused",
      // Run on… leads to another terminal; it declines nothing (#9110).
      ...(action ? { action, link: runOn } : { action: runOn }),
    });
    return;
  }
  toast.failure({
    title,
    reason: t("automation.refused.noneConnected"),
    details: blocks.map((b) => `${b.title}: ${b.word}`),
    testId: "automation-refused",
    action: runOn,
  });
}
