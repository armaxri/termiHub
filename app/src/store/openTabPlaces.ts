/**
 * Every open tab of this window and where it is (#7930): the command palette's
 * "Open tabs" part finds a session by name across panels and tab groups, and a
 * saved connection that already has a tab goes to it instead of opening a
 * second session.
 */
import type { TerminalTab } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";
import { panelPlace } from "@/utils/panelTargets";
import { getTabDisplayTitle } from "@/utils/editorTabTitle";
import type { ComposedLayoutState } from "./layoutBridge";
import type { WindowTabTarget } from "./otherWindowTabs";
import { getComposedLayout, type LayoutViewState } from "./layoutHelpers";

/** An open tab and where it is. */
export interface OpenTabPlace {
  tab: TerminalTab;
  /** The title its tab shows, numbered like the strip when two match. */
  title: string;
  groupId: string;
  panelId: string;
  /**
   * Where it is, in words: "Prod · Right panel". The group is named only when
   * the window has more than one, the panel only when its group is split;
   * empty when there is nothing to tell apart.
   */
  where: string;
  /** The tab the user is on: the active tab of the focused panel. */
  current: boolean;
  /**
   * The other window that holds the tab (#8683), and where in it; absent for
   * a tab of this window. `where` then starts with the window's name.
   */
  window?: { label: string; name: string; target: WindowTabTarget };
}

/** "Right panel", or "Pane 3" when the place alone is ambiguous. */
function panelWords(place: string): string {
  return place.startsWith("Pane ") ? place : `${place} panel`;
}

/**
 * Every tab of every tab group, in group, panel and strip order. The active
 * group's tree is the live one.
 */
export function openTabPlaces(state: LayoutViewState): OpenTabPlace[] {
  return openTabPlacesIn(getComposedLayout(state));
}

/** {@link openTabPlaces} of a composed layout, for a memo over a reactive read. */
export function openTabPlacesIn(layout: ComposedLayoutState): OpenTabPlace[] {
  const { tabGroups, activeTabGroupId, activePanelId } = layout;
  const allTabs = tabGroups.flatMap((g) => getAllLeaves(g.rootPanel).flatMap((l) => l.tabs));
  const nameGroups = tabGroups.length > 1;
  return tabGroups.flatMap((group) => {
    const leaves = getAllLeaves(group.rootPanel);
    return leaves.flatMap((leaf) => {
      const place = leaves.length > 1 ? panelPlace(group.rootPanel, leaf.id) : null;
      const where = [nameGroups ? group.name : null, place ? panelWords(place) : null]
        .filter((part): part is string => !!part)
        .join(" · ");
      return leaf.tabs.map((tab) => ({
        tab,
        title: getTabDisplayTitle(tab, allTabs),
        groupId: group.id,
        panelId: leaf.id,
        where,
        current:
          group.id === activeTabGroupId && leaf.id === activePanelId && leaf.activeTabId === tab.id,
      }));
    });
  });
}

/** Tab kinds that show a connection's session (not its editor). */
const SESSION_CONTENT = new Set<TerminalTab["contentType"]>([
  "terminal",
  "file-browser",
  "remote-desktop",
  "agent-error",
]);

/**
 * The open session tab of saved connection `connectionId`, in any tab group:
 * the one the user is on, then one in the active group, then the first. `null`
 * when the connection has no open tab.
 */
export function openSessionOfConnection(
  state: LayoutViewState,
  connectionId: string
): OpenTabPlace | null {
  const layout = getComposedLayout(state);
  return openSessionIn(openTabPlacesIn(layout), layout.activeTabGroupId, connectionId);
}

/** {@link openSessionOfConnection} among already-listed `all` places. */
export function openSessionIn(
  all: readonly OpenTabPlace[],
  activeGroup: string,
  connectionId: string
): OpenTabPlace | null {
  if (!connectionId) return null;
  return openSessionWhere(all, activeGroup, (tab) => tab.connectionId === connectionId);
}

/** Whether `tab` is a session of definition `definitionId` saved on agent `agentId`. */
function isAgentSessionOf(tab: TerminalTab, agentId: string, definitionId: string): boolean {
  const ref = tab.workspaceAgentRef;
  if (ref?.agentId === agentId && ref.definitionId === definitionId) return true;
  const config = tab.config?.config as Record<string, unknown> | undefined;
  return config?.agentId === agentId && config?.definitionId === definitionId;
}

/**
 * The open session tab of definition `definitionId` saved on agent `agentId`
 * (#9224), among `all`, picked as {@link openSessionIn} picks a saved
 * connection's: a connection saved on an agent goes to its open tab too.
 */
export function openAgentSessionIn(
  all: readonly OpenTabPlace[],
  activeGroup: string,
  agentId: string,
  definitionId: string
): OpenTabPlace | null {
  if (!agentId || !definitionId) return null;
  return openSessionWhere(all, activeGroup, (tab) => isAgentSessionOf(tab, agentId, definitionId));
}

/**
 * The session tab among `all` that `matches`: the one the user is on, then
 * the active one of the active group, then one in the active group, then the
 * first. `null` when none matches.
 */
function openSessionWhere(
  all: readonly OpenTabPlace[],
  activeGroup: string,
  matches: (tab: TerminalTab) => boolean
): OpenTabPlace | null {
  const places = all.filter((p) => SESSION_CONTENT.has(p.tab.contentType) && matches(p.tab));
  return (
    places.find((p) => p.current) ??
    places.find((p) => p.groupId === activeGroup && p.tab.isActive) ??
    places.find((p) => p.groupId === activeGroup) ??
    places[0] ??
    null
  );
}
