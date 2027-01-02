/**
 * The items each list hides while their delete waits out the Undo window
 * (#7909). `useUndoableDelete` hides an item here; the list renders through
 * `useWithoutHidden` so it disappears at once and comes back on Undo.
 */

import { createHiddenSet } from "@/utils/hiddenItems";

export const hiddenAutomations = createHiddenSet();
export const hiddenSchedules = createHiddenSet();
export const hiddenWorkspaces = createHiddenSet();
export const hiddenAgentConnections = createHiddenSet();
export const hiddenAgentFolders = createHiddenSet();
export const hiddenHistoryEntries = createHiddenSet();
/** Automation runs removed from the History (#7967). */
export const hiddenAutomationRuns = createHiddenSet();
export const hiddenAutomationFolders = createHiddenSet();
/** Services folders, of either group (#9278). */
export const hiddenServiceFolders = createHiddenSet();
/** Monitors folders (#9935). */
export const hiddenMonitorFolders = createHiddenSet();
/** Workspaces folders (#9419). */
export const hiddenWorkspaceFolders = createHiddenSet();
/** Network tool runs removed from a tool's History (#9687). */
export const hiddenNetworkToolRuns = createHiddenSet();
/** Saved Wake-on-LAN devices (#9686). */
export const hiddenWolDevices = createHiddenSet();
/** A file server's requests, cleared from its Activity, by `<serverId>:<seq>` (#9822). */
export const hiddenAccessLogEntries = createHiddenSet();
/** Saved remote agents (#10132): the agent removes itself once the Undo window ends. */
export const hiddenRemoteAgents = createHiddenSet();
