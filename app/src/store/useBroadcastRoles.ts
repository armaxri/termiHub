/**
 * `useBroadcastRoles` — the live input of the shared broadcast-role decision
 * (#9114): the authoritative broadcast membership, the connected subset the
 * fan-out reaches and the source's title. Every broadcast cue renders from
 * this, through {@link broadcastRoleOf}, so the tab badge, the panel ring, the
 * toolbar chip, the pane notice and the status-bar rows always agree.
 */

import { useMemo } from "react";

import { useAppStore } from "./appStore";
import { collectLiveTabs } from "./layoutHelpers";
import { useProjectedBroadcast } from "./useProjectedBroadcast";
import { useProjectedSessionLifecycleMaps } from "./useSessionLifecycle";
import {
  broadcastReach,
  broadcastRoleOf,
  type BroadcastCue,
  type BroadcastReach,
  type BroadcastRole,
  type BroadcastRoleState,
} from "@/utils/broadcastRole";
import type { BroadcastScope } from "@/types/terminal";

/** The broadcast roles of this window's tabs, and what the cues name. */
export interface BroadcastRolesView extends BroadcastRoleState {
  /** How the members were chosen; a manual Add / Remove makes it `"custom"` (#9165). */
  scope: BroadcastScope;
  /** The source tab's title (`""` while inactive). */
  sourceTitle: string;
  /** Connected members of all members, source included. */
  reach: BroadcastReach;
  /** The role of one tab. */
  roleOf: (tabId: string | null) => BroadcastRole;
  /** The role of one tab plus what its badge names. */
  cueOf: (tabId: string | null) => BroadcastCue;
}

/** Read the broadcast roles; re-renders on membership, connection and title changes. */
export function useBroadcastRoles(): BroadcastRolesView {
  const broadcast = useProjectedBroadcast();
  // The connected filter reads the session-lifecycle region; subscribing here
  // re-renders the cue when a member drops or reconnects.
  useProjectedSessionLifecycleMaps();
  const connectedKey = useAppStore((s) => s.getBroadcastTargetTabIds().join("\n"));
  const sourceTabId = broadcast.active ? broadcast.sourceTabId : null;
  const sourceTitle = useAppStore((s) =>
    sourceTabId ? (collectLiveTabs(s).find((tab) => tab.id === sourceTabId)?.title ?? "") : ""
  );

  return useMemo(() => {
    const state: BroadcastRoleState = {
      active: broadcast.active,
      sourceTabId: broadcast.sourceTabId,
      targetTabIds: broadcast.targetTabIds,
      connectedTabIds: new Set(connectedKey ? connectedKey.split("\n") : []),
    };
    const reach = broadcastReach(state);
    const roleOf = (tabId: string | null) => broadcastRoleOf(tabId, state);
    return {
      ...state,
      scope: broadcast.scope,
      sourceTitle,
      reach,
      roleOf,
      cueOf: (tabId) => ({ role: roleOf(tabId), sourceTitle, reach }),
    };
  }, [broadcast, connectedKey, sourceTitle]);
}
