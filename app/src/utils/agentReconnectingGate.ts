/**
 * What the UI offers for an agent that is reconnecting (#7346).
 *
 * While an agent's link is down the backend refuses, at once, every request
 * that changes something on the agent's host and that only a user action
 * sends (#7318): file delete, rename, new folder, copy, symlink, permissions
 * and owner; process kill; create, update and delete of the agent's saved
 * connections and folders. Offering those as if the agent were connected lets
 * the user click into an error.
 *
 * One rule for every surface — the file browser of an agent-hosted session,
 * its process list, and the Remote Agents tree:
 *
 * - **The control is disabled and says why.** A menu carries
 *   {@link agentChangesUnavailableReason} as its first line; a button carries
 *   it as its tooltip; the file browser shows it as a status line.
 * - **A path that reaches the action anyway** (a key, a drag, a dialog opened
 *   before the link dropped) is stopped with the same sentence as one
 *   replaceable notice ({@link refuseAgentChangeWhileReconnecting}).
 * - **A refusal that still comes back from the backend** reads as that
 *   plain sentence too, never as a raw "Remote agent error": `failureReason`
 *   words it for every failure toast, `fileOpError` for the file browser.
 */

import { useMemo } from "react";

import { toast } from "@/components/ui/Toast";
import { t } from "@/i18n/catalog";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";

import { readConfigString } from "./connectionConfigFields";

/** The one sentence a disabled change action shows while its agent reconnects. */
export function agentChangesUnavailableReason(): string {
  return t("agent.reconnecting.changesUnavailable");
}

/** Whether `agentId` names an agent whose link is reconnecting. */
export function isAgentReconnecting(
  agents: readonly Pick<RemoteAgentDefinition, "id" | "connectionState">[],
  agentId: string | null | undefined
): boolean {
  if (!agentId) return false;
  return agents.some((a) => a.id === agentId && a.connectionState === "reconnecting");
}

/** The agent that hosts `tab`'s session, if an agent does. */
export function agentIdOfTab(tab: Pick<TerminalTab, "config"> | null | undefined): string | null {
  return (tab && readConfigString(tab.config, "agentId")) || null;
}

/** File-browser actions the backend refuses while the agent reconnects. */
const BLOCKED_FILE_ACTIONS: ReadonlySet<string> = new Set([
  "cut",
  "paste",
  "moveTo",
  "copyTo",
  "rename",
  "permissions",
  "owner",
  "symlink",
  "delete",
  "deletePermanently",
  "newFolder",
]);

/** Whether the file-browser action `action` changes the agent's host. */
export function isBlockedFileAction(action: string): boolean {
  return BLOCKED_FILE_ACTIONS.has(action);
}

/** Toast id of the notice: a second refused action replaces the first. */
export const AGENT_CHANGES_UNAVAILABLE_TOAST_ID = "agent-reconnecting-changes-unavailable";

/**
 * Stop a change action that was reached while the agent reconnects: show the
 * reason once (replaceable). Returns whether it was blocked, so a handler can
 * write `if (refuseAgentChangeWhileReconnecting(blocked)) return;`.
 *
 * `blocked` may be the reason itself, for a surface whose changes are also
 * unavailable for another cause (the file browser's dropped session, #8930);
 * `true` shows the agent's sentence, `false` / `null` lets the action run.
 */
export function refuseAgentChangeWhileReconnecting(blocked: boolean | string | null): boolean {
  if (!blocked) return false;
  const reason = typeof blocked === "string" ? blocked : agentChangesUnavailableReason();
  // toast-policy: explains-outcome — a key or drag did nothing; this says why
  toast.info(reason, { id: AGENT_CHANGES_UNAVAILABLE_TOAST_ID });
  return true;
}

/** Whether the agent `agentId` is reconnecting (reactive). */
export function useAgentReconnecting(agentId: string | null | undefined): boolean {
  const { remoteAgents } = useProjectedAgents();
  return isAgentReconnecting(remoteAgents, agentId);
}

/**
 * Whether the session `sessionId` is hosted by an agent that is reconnecting
 * (reactive on the agent's state). `false` for a direct session and for no
 * session. A session never changes its host, so the tab is looked up once.
 */
export function useSessionAgentReconnecting(sessionId: string | null | undefined): boolean {
  const agentId = useMemo(() => {
    if (!sessionId) return null;
    const tab = getAllTabsAcrossGroupTrees().find(
      (t) => t.sessionId === sessionId && !t.editorMeta
    );
    return agentIdOfTab(tab);
  }, [sessionId]);
  return useAgentReconnecting(agentId);
}
