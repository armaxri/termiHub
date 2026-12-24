/**
 * The guards for bulk-closing tabs: a whole tab group (#4306), every group
 * but one (#8382) and a split panel (#4314).
 *
 * Closing a group or panel unmounts every tab in it, so each live terminal
 * session ends and each unsaved editor is discarded. Every user-facing group
 * close path (the chip X, the chip's "Close group" item, the close-tab-group
 * shortcut) and the panel close button route through here so none of them can
 * skip the confirmation.
 */
import { useAppStore } from "@/store/appStore";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { currentSettingsView } from "@/store/settingsBridge";
import { currentSessionView, effectiveExitedMap } from "@/store/sessionBridge";
import { getAllLeaves } from "@/utils/panelTree";
import { dirtyEditorTabs, tabCommandActivity, tabHasLiveSession } from "@/utils/tabLiveSession";
import {
  resolveCloseConfirm,
  settingsAskBeforeClose,
  type TabCloseTrigger,
} from "@/utils/closeConfirm";
import { mergeTargetLeaf, panelPlace } from "@/utils/panelTargets";
import { withProbedActivity, type ProbedActivity } from "@/utils/foregroundProbe";
import type { TerminalTab } from "@/types/terminal";

/**
 * What closing `tabs` at once would lose, and whether that warrants a prompt.
 *
 * Live sessions prompt when the `closeLiveSessionConfirm` choice asks for a
 * close started by `trigger` (#5844) of at least one of them: with
 * `"running"`, only a session running a program (or whose activity is
 * unknown) asks, so a group of idle prompts closes at once (#6751). Unsaved
 * editors always prompt, matching the single-tab dirty guard, which has no
 * opt-out. `runningCount` (of `liveCount`) lets the dialog name running
 * programs apart from idle sessions. `probed` holds the local foreground
 * probe's answers for tabs whose marks cannot tell (#6804, see
 * {@link closeAfterProbe}).
 */
export function assessBulkClose(
  tabs: TerminalTab[],
  trigger: TabCloseTrigger,
  probed?: ProbedActivity
): {
  liveCount: number;
  runningCount: number;
  dirtyCount: number;
  prompt: boolean;
} {
  const state = useAppStore.getState();
  const maps = {
    // Region-only exited map (#2625), read synchronously in an imperative handler.
    terminalExitedTabs: effectiveExitedMap(currentSessionView()),
    terminalSpawnErrors: state.terminalSpawnErrors,
  };
  const settings = currentSettingsView();
  let liveCount = 0;
  let runningCount = 0;
  let confirmLive = false;
  for (const tab of tabs) {
    if (!tabHasLiveSession(tab, maps)) continue;
    const activity = tabCommandActivity(tab.id, probed).state;
    liveCount += 1;
    if (activity === "running") runningCount += 1;
    if (settingsAskBeforeClose(settings, trigger, activity)) confirmLive = true;
  }
  const dirtyCount = dirtyEditorTabs(tabs, state.editorDirtyTabs).length;
  return { liveCount, runningCount, dirtyCount, prompt: confirmLive || dirtyCount > 0 };
}

/**
 * Raise the group-close confirmation when closing `groupId` would end live
 * sessions or discard unsaved editors. Returns `true` when the confirmation was
 * raised (the caller must not close), `false` when nothing would be lost.
 *
 * As a panel close leads with "Merge into …" (#6750), a group close leads with
 * "Move tabs to …" its neighbouring group (#8363), which keeps every session.
 * So it is raised whenever the close would end a session or lose an edit, even
 * an idle prompt the close-confirm choice would not ask about; only "Never
 * ask" closes such a group without it. With no neighbour (a lone group, which
 * cannot close), live sessions prompt when the `closeLiveSessionConfirm`
 * choice asks for a close started by `trigger` (the chip X is a pointer close,
 * the close-group shortcut a shortcut one); unsaved editors always prompt.
 */
export function requestTabGroupCloseConfirm(
  groupId: string,
  trigger: TabCloseTrigger = "pointer",
  probed?: ProbedActivity
): boolean {
  const groups = getLayoutTabGroups();
  const index = groups.findIndex((g) => g.id === groupId);
  if (index === -1) return false;
  const group = groups[index];
  const assessed = assessBulkClose(groupTabs(group), trigger, probed);
  // The neighbour that takes the closing group's place: the one before it, else after.
  const neighbour = groups[index - 1] ?? groups[index + 1];
  const mergeInto = neighbour ? { tabGroupId: neighbour.id, name: neighbour.name } : undefined;
  if (!shouldAsk(assessed, !!mergeInto)) return false;
  const { liveCount, runningCount, dirtyCount } = assessed;
  useAppStore.getState().setPendingSessionCloseConfirm({
    kind: "group",
    tabGroupId: groupId,
    label: group.name,
    liveCount,
    runningCount,
    dirtyCount,
    trigger,
    ...(mergeInto ? { mergeInto } : {}),
  });
  return true;
}

/** Close `groupId`, first confirming when it would end live sessions or lose edits. */
export function closeTabGroupGuarded(groupId: string): void {
  const group = getLayoutTabGroups().find((g) => g.id === groupId);
  closeAfterProbe(group ? groupTabs(group) : [], "pointer", (probed, waited) => {
    if (waited && !getLayoutTabGroups().some((g) => g.id === groupId)) return;
    if (requestTabGroupCloseConfirm(groupId, "pointer", probed)) return;
    useAppStore.getState().closeTabGroup(groupId);
  });
}

/**
 * Raise one confirmation for closing every group but `keepGroupId` (#8382),
 * counting the live sessions and unsaved editors of all of them together. It
 * leads with "Move tabs to …" the kept group, so, like a single group close,
 * it is raised whenever the close would end a session or lose an edit, unless
 * the close-confirm choice is "Never ask". Returns `true` when raised.
 */
export function requestOtherTabGroupsCloseConfirm(
  keepGroupId: string,
  probed?: ProbedActivity
): boolean {
  const groups = getLayoutTabGroups();
  const keep = groups.find((g) => g.id === keepGroupId);
  const others = groups.filter((g) => g.id !== keepGroupId);
  if (!keep || others.length === 0) return false;
  const assessed = assessBulkClose(others.flatMap(groupTabs), "pointer", probed);
  if (!shouldAsk(assessed, true)) return false;
  const { liveCount, runningCount, dirtyCount } = assessed;
  useAppStore.getState().setPendingSessionCloseConfirm({
    kind: "groups",
    tabGroupIds: others.map((g) => g.id),
    names: others.map((g) => g.name),
    keep: { tabGroupId: keep.id, name: keep.name },
    liveCount,
    runningCount,
    dirtyCount,
  });
  return true;
}

/**
 * Close every tab group but `keepGroupId` (the chip menu's "Close other
 * groups", #8382), first confirming once for all of them when they would end
 * live sessions or lose edits.
 */
export function closeOtherTabGroupsGuarded(keepGroupId: string): void {
  const others = () => getLayoutTabGroups().filter((g) => g.id !== keepGroupId);
  closeAfterProbe(others().flatMap(groupTabs), "pointer", (probed, waited) => {
    if (waited && !getLayoutTabGroups().some((g) => g.id === keepGroupId)) return;
    if (others().length === 0) return;
    if (requestOtherTabGroupsCloseConfirm(keepGroupId, probed)) return;
    closeTabGroupsNow(
      others().map((g) => g.id),
      keepGroupId
    );
  });
}

/**
 * Close `groupIds` at once, showing `keepGroupId` first so no group about to
 * close becomes the shown one on the way.
 */
export function closeTabGroupsNow(groupIds: readonly string[], keepGroupId: string): void {
  const state = useAppStore.getState();
  state.setActiveTabGroup(keepGroupId);
  for (const id of groupIds) useAppStore.getState().closeTabGroup(id);
}

/**
 * Whether a bulk close that can move its tabs elsewhere instead (`canMerge`)
 * must ask: when it would lose an edit, or end a session while the
 * close-confirm choice is not "Never ask", since the move keeps them (#6750,
 * #8363). Without a move, the assessment's own `prompt` decides.
 */
function shouldAsk(
  { liveCount, dirtyCount, prompt }: ReturnType<typeof assessBulkClose>,
  canMerge: boolean
): boolean {
  if (prompt) return true;
  if (!canMerge) return false;
  return (
    dirtyCount > 0 || (liveCount > 0 && resolveCloseConfirm(currentSettingsView()) !== "never")
  );
}

/**
 * Run a bulk close's decision once the local foreground probe has answered for
 * those of `tabs` whose marks cannot tell (#6804): at once when none needs it
 * or the close-confirm choice never asks for `trigger`. See
 * `withProbedActivity`.
 */
export function closeAfterProbe(
  tabs: readonly TerminalTab[],
  trigger: TabCloseTrigger,
  decide: (probed: ProbedActivity, waited: boolean) => void
): void {
  withProbedActivity(tabs, decide, settingsAskBeforeClose(currentSettingsView(), trigger));
}

function groupTabs(group: { rootPanel: Parameters<typeof getAllLeaves>[0] }): TerminalTab[] {
  return getAllLeaves(group.rootPanel).flatMap((leaf) => leaf.tabs);
}

/**
 * Raise the panel-close confirmation when removing split panel `panelId` would
 * end live sessions or discard unsaved editors. Returns `true` when
 * the confirmation was raised (the caller must not close), `false` when nothing
 * would be lost.
 *
 * When the panel has a neighbour, the dialog leads with "Merge into …" (#6750),
 * which keeps every session, and so it is raised whenever the close would end
 * a session or lose an edit, even an idle prompt the close-confirm choice
 * would not ask about. Only "Never ask" closes such a panel without it.
 */
export function requestPanelCloseConfirm(panelId: string, probed?: ProbedActivity): boolean {
  const root = getLayoutTabGroups()
    .map((g) => g.rootPanel)
    .find((r) => getAllLeaves(r).some((leaf) => leaf.id === panelId));
  const panel = root ? getAllLeaves(root).find((leaf) => leaf.id === panelId) : undefined;
  if (!root || !panel) return false;
  const assessed = assessBulkClose(panel.tabs, "pointer", probed);
  const { liveCount, runningCount, dirtyCount } = assessed;
  const target = mergeTargetLeaf(root, panelId);
  const mergeInto = target
    ? { panelId: target.id, place: panelPlace(root, target.id) ?? "the next panel" }
    : undefined;
  if (!shouldAsk(assessed, !!mergeInto)) return false;
  useAppStore.getState().setPendingSessionCloseConfirm({
    kind: "panel",
    panelId,
    liveCount,
    runningCount,
    dirtyCount,
    tabCount: panel.tabs.length,
    ...(mergeInto ? { mergeInto } : {}),
  });
  return true;
}

/** Remove split panel `panelId`, first confirming when it would end sessions or lose edits. */
export function closePanelGuarded(panelId: string): void {
  closeAfterProbe(findPanel(panelId)?.tabs ?? [], "pointer", (probed, waited) => {
    if (waited && !findPanel(panelId)) return;
    if (requestPanelCloseConfirm(panelId, probed)) return;
    useAppStore.getState().removePanel(panelId);
  });
}

function findPanel(panelId: string) {
  return getLayoutTabGroups()
    .flatMap((g) => getAllLeaves(g.rootPanel))
    .find((leaf) => leaf.id === panelId);
}
