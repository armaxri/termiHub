/**
 * Store actions behind the shared connect-failure buttons (#5377) for tabs
 * that are not handed their panel id (remote-desktop and file-browser tabs).
 */
import { useAppStore } from "@/store/appStore";
import { getLayoutRenderTree } from "@/store/layoutSelectors";
import {
  editFieldsForFailure,
  type BackendFamily,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";
import type { ConnectionEditorFocusRequest } from "@/types/terminal";
import type { JumpHostConfig } from "@/types/connection";
import type { JumpHostFailure } from "@/types/generated/JumpHostFailure";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { getJumpHosts } from "@/utils/jumpHost";
import {
  classifyJumpHostFailure,
  type TestFailure,
} from "@/components/ConnectionEditor/testResultCopy";
import type { RunLocation } from "@/types/tunnel";
import { failureStepRunLocation } from "@/utils/networkToolActions";
import { findLeafByTab } from "@/utils/panelTree";
import { clock } from "@/utils/clock";

/** Close `tabId` in whichever panel of the active group holds it. */
export function closeTabById(tabId: string): void {
  const leaf = findLeafByTab(getLayoutRenderTree(), tabId);
  if (leaf) useAppStore.getState().closeTab(tabId, leaf.id);
}

/**
 * The editor focus request for a failure of `kind` on a `family` connection:
 * the field that most likely needs fixing (#5183, #6589), with the keys to try
 * when the form does not show it.
 */
export function focusRequestForFailure(
  kind: ConnectionErrorKind,
  family: BackendFamily
): ConnectionEditorFocusRequest {
  const [field, ...alternates] = editFieldsForFailure(kind, family);
  return {
    field: field ?? "host",
    ...(alternates.length > 0 ? { alternates } : {}),
    nonce: clock.now(),
  };
}

/**
 * A connect that failed at a jump host (#8925), worded and pointed at the
 * hop's field the way the editor's Test is (#8889): read against the saved
 * connection's chain, the one Edit connection opens, else the tab's own.
 */
export function jumpHostConnectFailure(
  jumpHost: JumpHostFailure,
  kind: ConnectionErrorKind,
  message: string,
  connectionId: string | undefined,
  tabHops: readonly JumpHostConfig[] = []
): TestFailure {
  const saved = connectionId
    ? currentConnectionsView().connections.find((c) => c.id === connectionId)
    : undefined;
  const proxyJump = saved ? getJumpHosts(saved.config) : tabHops;
  return classifyJumpHostFailure(jumpHost, kind, message, { proxyJump });
}

/**
 * The editor focus request for a jump-host failure (#8925): the hop field its
 * classification points at, or `null` when it points at none (the
 * connection's own proxy failed, or the cause is unknown).
 */
export function focusRequestForHopFailure(
  failure: TestFailure
): ConnectionEditorFocusRequest | null {
  const [field] = failure.fields;
  return failure.hop && field ? { field, nonce: clock.now() } : null;
}

/**
 * Open the saved connection's editor on the field that most likely needs
 * fixing for this failure (#5183, #6589).
 */
export function editConnectionForFailure(
  connectionId: string,
  kind: ConnectionErrorKind,
  family: BackendFamily = "unknown"
): void {
  useAppStore
    .getState()
    .openConnectionEditorTab(connectionId, undefined, focusRequestForFailure(kind, family));
}

/** The session types whose host a failure screen pings or looks up (#6833). */
export const NETWORK_HOST_TYPES: ReadonlySet<string> = new Set(["ssh", "telnet"]);

/** What a terminal tab's failure screens offer besides Retry (#8496). */
export interface TerminalFailureSteps {
  /** **Edit connection** shows: a saved connection not run through an agent. */
  canEdit: boolean;
  /**
   * Where **Ping host** / **Look up host** runs (#6878), for a kind that has
   * one (`NetworkStepButton`); `null`: no network step can run.
   */
  networkStepRunLocation: RunLocation | undefined | null;
}

/**
 * The secondary actions of a terminal tab's failure, the same on the connect
 * screen and on the session-end and reconnect strips (#8496): Edit connection
 * for a saved connection, and the network step for a host a tab reaches over
 * the network, from the agent an agent session runs on.
 */
export function terminalFailureSteps(target: {
  sessionType: string;
  viaAgent: boolean;
  agentId?: string;
  connectionId?: string;
}): TerminalFailureSteps {
  const runLocation = failureStepRunLocation(target.viaAgent, target.agentId);
  return {
    canEdit: !!target.connectionId && !target.viaAgent,
    networkStepRunLocation: NETWORK_HOST_TYPES.has(target.sessionType) ? runLocation : null,
  };
}
