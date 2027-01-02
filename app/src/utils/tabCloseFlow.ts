/**
 * The single close-tab decision shared by every single-tab close path (#5189):
 * the tab X, middle-click, the tab context menu's Close, and the close-tab
 * shortcut / palette entry.
 *
 * Every path asks the same questions in the same order, so the same tab gets
 * the same dialog (or none) and the same Reopen toast whatever triggered it:
 *
 * 1. Unsaved edits — {@link routeDirtyTabClose} (#4410). Always prompts.
 * 2. Persistent (background) session — closing only detaches, so it closes at
 *    once, like every close that loses nothing, and the toast says where the
 *    session keeps running, with Reattach and Show in sidebar (#10158). Never
 *    "work will be lost". The opt-in `confirmCloseBackgroundTab` (off by
 *    default) asks first, in the shared close dialog with `keeps:
 *    "background"`, whatever the trigger.
 * 3. Live session ({@link tabSessionLiveness}, #8643) — "will end its live
 *    session" (or "make is still running" when the shell reports a running
 *    program, #6751; or "may still run on the agent" while an agent session
 *    reconnects), with "Don't ask again"
 *    and a Reopen toast. Gated by the one `closeLiveSessionConfirm` choice for
 *    the trigger (#5844) and, for `"running"`, by what the session is doing: an
 *    idle prompt closes at once, an unknown activity still asks. A local shell
 *    whose marks cannot tell is asked of the backend's foreground probe first
 *    (#6804), so that one close waits for it (bounded, see `foregroundProbe`).
 *    The opt-out stops asking for that trigger only — so nobody loses the
 *    confirm they kept for the other kind of close.
 *    A session that has its `sessionId` but still reads `connecting` (the
 *    `connected` fold is on its way, #9640) asks too, with an unknown activity.
 *    A live remote desktop (#9542) or file browser (#9550) asks the same way,
 *    worded as a disconnect (`paneSessionCloseCopy`); what runs there is
 *    unknown, so the "running" choice asks. An upload running through its
 *    file route is named (#9557): "… and stops uploading “x.zip” (40%)".
 * 4. Anything else (exited / failed terminal, a connect still running, a
 *    direct link reconnecting, a session another termiHub or window took over
 *    (#9027), settings, clean editor, …) closes immediately, with a Reopen
 *    toast when the tab has a reconnectable config. Closing cancels the
 *    connect or the reconnect; a taken-over session keeps running where it is
 *    controlled.
 *
 * An automation running in the tab (#9028) always asks, as a window close
 * with a run does, and the dialog names it: "Closing “Bash 2” stops “Deploy”
 * (step 2 of 5)". Confirmed, the close stops the run first (`closeTab`), so
 * it ends as stopped, not failed.
 *
 * The take-over strip's Close tab goes through here too, so it asks exactly
 * when the tab X does.
 */
import { useAppStore } from "@/store/appStore";
import { currentSettingsView } from "@/store/settingsBridge";
import { currentSessionView, effectiveExitedMap } from "@/store/sessionBridge";
import {
  livenessEndsSession,
  paneSessionKind,
  takenOverBy,
  tabSessionActivity,
  tabSessionLiveness,
  type CloseSessionMaps,
  type TabSessionLiveness,
} from "@/utils/tabLiveSession";
import { runningAutomationOnTab, runningAutomationPhrase } from "@/utils/automationTabBadge";
import { withPaneTransfer } from "@/utils/paneSessionTransfer";
import { currentWorkflowRunView } from "@/store/workflowRunBridge";
import type { SessionCloseConfirmRequest } from "@/types/terminal";
import { routeDirtyTabClose } from "@/utils/tabCloseGuard";
import { backgroundSessionHost, reopenPayloadForTab, showReopenToast } from "@/utils/reopenTab";
import { settingsAskBeforeClose, type TabCloseTrigger } from "@/utils/closeConfirm";
import { withProbedActivity } from "@/utils/foregroundProbe";
import { openTabIds } from "@/store/layoutSelectors";
import type { TerminalTab } from "@/types/terminal";

export type { TabCloseTrigger };

type ClosableTab = Pick<
  TerminalTab,
  | "id"
  | "title"
  | "connectionType"
  | "config"
  | "contentType"
  | "persistentConnectionId"
  | "sessionId"
>;

/** Tabs whose close waits for the foreground probe; a repeated close is ignored meanwhile. */
const probingTabs = new Set<string>();

/**
 * Run the close decision for `tab` (in `panelId`), including the unsaved-edits
 * gate. Returns `"generic-prompt"` when the tab is dirty without a prompt of its
 * own: the caller then shows its unsaved-changes confirm and, on confirm, calls
 * {@link continueTabClose}. Otherwise the request is fully handled (`"handled"`).
 */
export function requestTabClose(
  tab: ClosableTab,
  panelId: string,
  trigger: TabCloseTrigger
): "handled" | "generic-prompt" {
  const route = routeDirtyTabClose(tab, panelId);
  if (route === "self-prompt") return "handled";
  if (route === "generic-prompt") return "generic-prompt";
  continueTabClose(tab, panelId, trigger);
  return "handled";
}

/**
 * Continue a close once any unsaved-changes gate has cleared: show the
 * persistent-session notice or the live-session confirm when one applies,
 * otherwise close now and offer Reopen.
 */
export function continueTabClose(
  tab: ClosableTab,
  panelId: string,
  trigger: TabCloseTrigger
): void {
  const state = useAppStore.getState();
  const settings = currentSettingsView();

  if (tab.persistentConnectionId) {
    // A run in it stops with the tab (#9028): that asks, whatever the notice choice.
    if (askAboutAutomation(tab, panelId, trigger, "background")) return;
    if (settings.confirmCloseBackgroundTab === true) {
      state.setPendingSessionCloseConfirm(
        withKeeps(tabConfirm(tab, panelId, trigger, null), "background")
      );
      return;
    }
    closeAndOfferReopen(tab, panelId);
    return;
  }

  const maps = closeMaps();
  const liveness = tabSessionLiveness(tab, maps);
  if (!livenessEndsSession(liveness)) {
    if (askAboutAutomation(tab, panelId, trigger, keepsWhenEndingNothing(tab, liveness, maps))) {
      return;
    }
    closeAndOfferReopen(tab, panelId);
    return;
  }
  if (probingTabs.has(tab.id)) return;
  // Ask the probe only when a confirm could follow: for a choice that never
  // asks for this trigger, the answer changes nothing. Only a live session's
  // answer counts (an agent's shell is not this machine's).
  const mayAsk = liveness === "live" && settingsAskBeforeClose(settings, trigger);
  probingTabs.add(tab.id);
  withProbedActivity(
    [tab],
    (probed, waited) => {
      probingTabs.delete(tab.id);
      let now = liveness;
      if (waited) {
        // The tab may have closed, or its session ended, while the probe ran.
        if (!openTabIds().has(tab.id)) return;
        const nowMaps = closeMaps();
        now = tabSessionLiveness(tab, nowMaps);
        if (!livenessEndsSession(now)) {
          const keeps = keepsWhenEndingNothing(tab, now, nowMaps);
          if (askAboutAutomation(tab, panelId, trigger, keeps)) return;
          closeAndOfferReopen(tab, panelId);
          return;
        }
      }
      const activity = tabSessionActivity(tab.id, now, probed);
      const automation = automationOnTab(tab.id);
      const pane = paneSessionKind(tab.contentType);
      if (automation || settingsAskBeforeClose(currentSettingsView(), trigger, activity.state)) {
        useAppStore.getState().setPendingSessionCloseConfirm({
          ...tabConfirm(tab, panelId, trigger, automation),
          ...(activity.state === "running" ? { running: { program: activity.command } } : {}),
          ...(now === "agentReconnecting" ? { agentReconnecting: true } : {}),
          ...(pane ? { paneSession: pane } : {}),
          // An upload running through its file route stops with it (#9557).
          ...withPaneTransfer(tab),
        });
        return;
      }
      closeAndOfferReopen(tab, panelId);
    },
    mayAsk
  );
}

/** The maps the close rule reads, now. */
function closeMaps(): CloseSessionMaps {
  const sessions = currentSessionView();
  const state = useAppStore.getState();
  return {
    // #2625: region-only exited map, read synchronously in this imperative path.
    terminalExitedTabs: effectiveExitedMap(sessions),
    terminalSpawnErrors: state.terminalSpawnErrors,
    // A live remote desktop (#9542) or file browser (#9550) asks too.
    remoteDesktopStates: state.remoteDesktopStates,
    fileBrowserTabStates: state.fileBrowserTabStates,
    sessions,
    // A session another window took over keeps running there (#9027).
    isSessionWindowEvicted: state.isSessionWindowEvicted,
    // A created session still reading connecting is asked about (#9640).
    startingConnects: state.startingConnects,
  };
}

type TabConfirm = Extract<SessionCloseConfirmRequest, { kind: "tab" }>;

/** What a close that ends no session leaves of the tab's session (#9027). */
function keepsWhenEndingNothing(
  tab: ClosableTab,
  liveness: TabSessionLiveness,
  maps: CloseSessionMaps
): NonNullable<TabConfirm["keeps"]> {
  if (liveness === "takenOver") return takenOverBy(tab, maps) ?? "none";
  return "none";
}

/** The automation running in the tab, as the dialog names it (#9028), or `null`. */
function automationOnTab(tabId: string): string | null {
  const info = runningAutomationOnTab(
    useAppStore.getState().macroPlayback,
    currentWorkflowRunView().runs,
    tabId
  );
  return info ? runningAutomationPhrase(info) : null;
}

function tabConfirm(
  tab: ClosableTab,
  panelId: string,
  trigger: TabCloseTrigger,
  automation: string | null
): TabConfirm {
  return {
    kind: "tab",
    tabId: tab.id,
    panelId,
    label: tab.title,
    reopen: reopenPayloadForTab(tab),
    trigger,
    ...(automation ? { automation } : {}),
  };
}

/**
 * Raise the close confirm for a tab whose close ends no session but stops an
 * automation running in it (#9028). Returns whether it was raised.
 */
function askAboutAutomation(
  tab: ClosableTab,
  panelId: string,
  trigger: TabCloseTrigger,
  keeps: NonNullable<TabConfirm["keeps"]>
): boolean {
  const automation = automationOnTab(tab.id);
  if (!automation) return false;
  useAppStore
    .getState()
    .setPendingSessionCloseConfirm(withKeeps(tabConfirm(tab, panelId, trigger, automation), keeps));
  return true;
}

/**
 * `confirm` for a close that ends no session (#9027): what `keeps` running,
 * and for a background session on an agent, the agent it keeps running on
 * (#10158).
 */
function withKeeps(confirm: TabConfirm, keeps: NonNullable<TabConfirm["keeps"]>): TabConfirm {
  const session = keeps === "background" ? confirm.reopen?.background : undefined;
  const host = session ? backgroundSessionHost(session) : undefined;
  return { ...confirm, keeps, ...(host ? { host } : {}) };
}

function closeAndOfferReopen(tab: ClosableTab, panelId: string): void {
  useAppStore.getState().closeTab(tab.id, panelId);
  showReopenToast(reopenPayloadForTab(tab));
}
