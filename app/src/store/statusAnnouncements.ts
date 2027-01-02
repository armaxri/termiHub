/**
 * Screen reader announcements for state changes the user cannot see (#6595).
 *
 * Two feeds drive the app-level announcer (`app/src/services/announcer.ts`):
 *
 * - **Background tabs** — the `session-lifecycle` region. When a tab that is
 *   not on screen (another tab of its pane, another pane's hidden tab, another
 *   tab group) ends — disconnected, failed, exited, session lost, taken over —
 *   it is announced. So is a first connect that fails or is refused sign-in
 *   (#10319); a background connect that succeeds stays silent. The visible
 *   tab is never announced: its connection overlay already speaks through its
 *   own `LiveRegion` (#4331, #4514), and announcing it here would say it twice.
 * - **Agents** — the backend `agent-state-change` event
 *   (`handleAgentStateChange`). Connected after a connect, lost and reconnecting,
 *   reconnected and disconnected without the user asking. A failed connect
 *   (the row toasts it), a disconnect the user asked for, and the coordinated
 *   update reconnect (its own loading/success/error toast) are not announced.
 *
 * Both feeds read state transitions, never component renders, and the
 * announcer coalesces their bursts into one sentence.
 */
import type { RemoteAgentDefinition } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";
import { enqueueAnnouncement, type AnnouncementItem } from "@/services/announcer";
import { getAllLeaves } from "@/utils/panelTree";
import { frontendLog } from "@/utils/frontendLog";
import { reconnectFailureTitle } from "@/utils/failureTitles";
import type { AppState } from "./appStore";
import { useAppStore } from "./appStoreHandle";
import { getComposedLayout } from "./layoutHelpers";
import {
  logSessionBridgeFallback,
  onSessionView,
  type ProjectedSessionLifecycle,
} from "./sessionBridge";

type LayoutState = Pick<AppState, "layoutView" | "tabContent" | "layoutSplitMarks" | "zoomedTabId">;

/** Where an off-screen tab lives, and how to name it. */
export interface TabPlacement {
  tab: TerminalTab;
  /** Whether the tab is on screen right now (its overlay speaks for it). */
  visible: boolean;
  /** "tab in pane 2", "tab in group Ops" or "background tab". */
  where: string;
}

/**
 * Locate every tab of this window: whether it is on screen and where it sits.
 * A zoomed tab is the only visible one; otherwise each pane of the active tab
 * group shows its active tab. Tabs of other groups are never visible.
 */
export function placeTabs(state: LayoutState): Map<string, TabPlacement> {
  const layout = getComposedLayout(state);
  const placements = new Map<string, TabPlacement>();
  for (const group of layout.tabGroups) {
    const isActiveGroup = group.id === layout.activeTabGroupId;
    const root = isActiveGroup ? layout.rootPanel : group.rootPanel;
    const leaves = getAllLeaves(root);
    leaves.forEach((leaf, index) => {
      for (const tab of leaf.tabs) {
        const visible = state.zoomedTabId
          ? state.zoomedTabId === tab.id
          : isActiveGroup && leaf.activeTabId === tab.id;
        let where = "background tab";
        if (!isActiveGroup) where = `tab in group ${group.name}`;
        else if (leaves.length > 1) where = `tab in pane ${index + 1}`;
        placements.set(tab.id, { tab, visible, where });
      }
    });
  }
  return placements;
}

/**
 * What happened to a session that was live or still connecting, or `null`
 * when nothing to say.
 */
export function sessionEndOutcome(
  before: ProjectedSessionLifecycle | undefined,
  after: ProjectedSessionLifecycle
): { verb: string; politeness: AnnouncementItem["politeness"] } | null {
  if (!before || before.status === after.status) return null;
  // A first connect that fails or is refused sign-in (#10319). Only failures
  // are spoken, assertively like every other failure: a success or a user
  // cancel says nothing.
  if (before.status === "connecting") {
    if (after.status === "failed") return { verb: "could not connect", politeness: "assertive" };
    if (after.status === "authFailed") {
      return { verb: "was refused sign-in", politeness: "assertive" };
    }
    return null;
  }
  // Only a session that was up (or trying to come back) can be lost.
  if (before.status !== "connected" && before.status !== "reconnecting") return null;
  switch (after.status) {
    case "disconnected":
      // The user ended it (closed it, disconnected its agent): nothing to tell.
      if (after.endReason === "user" || after.exit?.reason === "killed") return null;
      if (after.endReason === "normal" || after.exit?.reason === "clean") {
        return { verb: "exited", politeness: "polite" };
      }
      return { verb: "disconnected", politeness: "assertive" };
    case "failed":
      return {
        verb: before.status === "reconnecting" ? "could not reconnect" : "failed",
        politeness: "assertive",
      };
    case "authFailed":
      return { verb: "was refused sign-in", politeness: "assertive" };
    case "sessionLost":
      return { verb: "lost its session", politeness: "assertive" };
    case "evicted":
      return { verb: "was taken over by another window", politeness: "assertive" };
    default:
      return null;
  }
}

/**
 * Announce the off-screen tabs whose sessions ended between `prev` and `next`.
 * Tabs of other windows (the region is shared) and visible tabs are skipped.
 */
export function announceSessionTransitions(
  next: Record<string, ProjectedSessionLifecycle>,
  prev: Record<string, ProjectedSessionLifecycle>,
  state: LayoutState = useAppStore.getState()
): void {
  let placements: Map<string, TabPlacement> | null = null;
  for (const [tabId, after] of Object.entries(next)) {
    const outcome = sessionEndOutcome(prev[tabId], after);
    if (!outcome) continue;
    placements ??= placeTabs(state);
    const placement = placements.get(tabId);
    if (!placement || placement.visible) continue;
    const name = placement.tab.title;
    enqueueAnnouncement({
      text: `${name} ${outcome.verb} (${placement.where})`,
      politeness: outcome.politeness,
      key: `tab:${tabId}`,
      group: { noun: "background tab", verb: outcome.verb, name },
    });
  }
}

let sessionFeedWired = false;

/**
 * Feed background-tab session changes to the announcer. Idempotent; called
 * once from `App.tsx` next to the mounted `Announcer`.
 */
export function installSessionAnnouncements(): void {
  if (sessionFeedWired) return;
  sessionFeedWired = true;
  onSessionView((next, prev) => {
    try {
      announceSessionTransitions(next, prev);
    } catch (err) {
      logSessionBridgeFallback("announce", err);
    }
  });
}

type AgentState = RemoteAgentDefinition["connectionState"];

/** The facts {@link agentTransitionAnnouncement} decides from. */
export interface AgentTransition {
  agentId: string;
  name: string;
  previous: AgentState | undefined;
  next: AgentState;
  /** The user disconnected or shut the agent down (backend reason or local intent). */
  userEnd: boolean;
  /** A coordinated update reconnect owns the agent; its toast speaks for it. */
  updatePending: boolean;
}

/** The announcement for one agent state change, or `null` for silence. */
export function agentTransitionAnnouncement(t: AgentTransition): AnnouncementItem | null {
  if (t.updatePending || t.previous === t.next) return null;
  const key = `agent:${t.agentId}`;
  switch (t.next) {
    case "connected":
      if (t.previous === "connecting") {
        return { text: `Connected to ${t.name}`, politeness: "polite", key };
      }
      if (t.previous === "reconnecting") {
        return { text: `${t.name} reconnected`, politeness: "polite", key };
      }
      return null;
    case "reconnecting":
      if (t.previous !== "connected") return null;
      return {
        text: `Lost connection to ${t.name}, reconnecting`,
        politeness: "assertive",
        key,
      };
    case "disconnected":
      // A connect that failed is toasted by the row; a user end needs no news.
      if (t.userEnd || t.previous === "connecting" || t.previous === undefined) return null;
      if (t.previous === "reconnecting") {
        return { text: reconnectFailureTitle(t.name), politeness: "assertive", key };
      }
      return { text: `${t.name} disconnected`, politeness: "assertive", key };
    default:
      return null;
  }
}

/** Announce one agent state change (called from the `agent-state-change` handler). */
export function announceAgentTransition(t: AgentTransition): void {
  const item = agentTransitionAnnouncement(t);
  if (!item) return;
  frontendLog("announcer", `agent ${t.agentId}: ${t.previous ?? "?"} -> ${t.next}`);
  enqueueAnnouncement(item);
}
