import { useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import { collectLiveTabs } from "@/store/layoutHelpers";
import { useProjectedSessionLifecycleMaps, type TerminalEnd } from "@/store/useSessionLifecycle";
import { isProcessEnd, type SessionEndKind } from "./dropCopy";
import { sessionEndNoticeForTab } from "./TerminalDisconnectOverlay";

/**
 * The one answer to "has this session's process exited?" (#5955, #7495). The
 * tab strip's "Process exited" mark, the agent sidebar's "Session ended" group
 * and the status bar's background count all read it, so the three never
 * disagree about whether a shell still runs.
 */

/**
 * The kind of end of every exited tab (#8279): the kind its session-end strip
 * names, which picks the strip's icon. The tab's mark and the agent's session
 * list draw the same one from it.
 */
export function sessionEndKindMap(
  exitedTabs: Readonly<Record<string, boolean>>,
  ends: Readonly<Record<string, TerminalEnd>>
): Record<string, SessionEndKind> {
  const map: Record<string, SessionEndKind> = {};
  for (const [tabId, end] of Object.entries(ends)) {
    if (!exitedTabs[tabId]) continue;
    map[tabId] = sessionEndNoticeForTab(tabId, end.exit, end.endCause).kind;
  }
  return map;
}

/**
 * The tabs whose session ended because its process exited (#5955), not because
 * a link dropped or the user disconnected it: every exited tab whose end the
 * session-end strip names a process end. `kinds` is the tabs'
 * {@link sessionEndKindMap}, when the caller has it already.
 */
export function processExitedTabMap(
  exitedTabs: Readonly<Record<string, boolean>>,
  ends: Readonly<Record<string, TerminalEnd>>,
  kinds: Readonly<Record<string, SessionEndKind>> = sessionEndKindMap(exitedTabs, ends)
): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const [tabId, kind] of Object.entries(kinds)) {
    if (isProcessEnd(kind)) map[tabId] = true;
  }
  return map;
}

/** An open tab and the persistent connection it shows, if any. */
export interface PersistentTabRef {
  id: string;
  persistentConnectionId?: string;
}

/**
 * The persistent connections whose process exited (#7495), each with the tab
 * that shows the exit. A connection counts once one of its tabs shows a
 * process exit and none of its tabs still runs the session: a tab that
 * restarted it holds a live session, so the connection runs again.
 */
export function exitedPersistentConnections(
  tabs: readonly PersistentTabRef[],
  exitedTabs: Readonly<Record<string, boolean>>,
  processExited: Readonly<Record<string, boolean>>
): ReadonlyMap<string, string> {
  const exited = new Map<string, string>();
  const live = new Set<string>();
  for (const tab of tabs) {
    const connectionId = tab.persistentConnectionId;
    if (!connectionId) continue;
    if (!exitedTabs[tab.id]) live.add(connectionId);
    else if (processExited[tab.id] && !exited.has(connectionId)) exited.set(connectionId, tab.id);
  }
  for (const connectionId of live) exited.delete(connectionId);
  return exited;
}

/** {@link processExitedTabMap} over the projected session lifecycle. */
export function useProcessExitedTabs(): Record<string, boolean> {
  const { terminalExitedTabs, terminalEnds } = useProjectedSessionLifecycleMaps();
  return useMemo(
    () => processExitedTabMap(terminalExitedTabs, terminalEnds),
    [terminalExitedTabs, terminalEnds]
  );
}

/**
 * {@link exitedPersistentConnections} over this window's open tabs and the
 * projected session lifecycle: persistent connection id → the tab that shows
 * its process exit.
 */
export function useExitedPersistentConnections(): ReadonlyMap<string, string> {
  const { terminalExitedTabs, terminalEnds } = useProjectedSessionLifecycleMaps();
  // A string, so the selector is stable while the persistent tabs stay the same.
  const key = useAppStore((s) =>
    JSON.stringify(
      collectLiveTabs(s)
        .filter((tab) => !!tab.persistentConnectionId)
        .map((tab) => ({ id: tab.id, persistentConnectionId: tab.persistentConnectionId }))
    )
  );
  return useMemo(
    () =>
      exitedPersistentConnections(
        JSON.parse(key) as PersistentTabRef[],
        terminalExitedTabs,
        processExitedTabMap(terminalExitedTabs, terminalEnds)
      ),
    [key, terminalExitedTabs, terminalEnds]
  );
}
