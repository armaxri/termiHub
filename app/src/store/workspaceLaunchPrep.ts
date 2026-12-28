/**
 * Preparing a workspace launch (#9800): the one step every way of opening a
 * workspace runs before it builds tabs, so the same workspace opens with the
 * same connected tabs whether it replaces this window's layout (Launch) or
 * opens in new windows (Open in new window).
 *
 * 1. A locked master-password store is unlocked once, up front, when any tab
 *    needs a stored secret, so the tabs do not each hit the lock.
 * 2. Every disconnected agent the workspace references that has saved
 *    credentials is connected, so its tabs come up live, not as agent errors.
 * 3. The stored secrets of every referenced saved connection are resolved and
 *    injected, so the tabs connect without prompting.
 */

import type { AppState } from "./appStore";
import { currentAgentsView } from "./agentsBridge";
import { currentConnectionsView } from "./connectionsBridge";
import type { SavedConnection } from "@/types/connection";
import type { WorkspaceTabDef, WorkspaceTabGroupDef } from "@/types/workspace";
import { getWorkspaceLeaves, type AgentContext } from "@/utils/workspaceLayout";
import { readConfigBoolean, readConfigString } from "@/utils/connectionConfigFields";
import { resolveConnectionCredential } from "@/utils/resolveConnectionCredential";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";

/** What a prepared launch hands to the step that builds the tabs. */
export interface PreparedWorkspaceLaunch {
  /** The saved connections, with the referenced ones' stored secrets injected. */
  connections: SavedConnection[];
  /**
   * The agents this preparation connected. Their `agent-state-change`
   * "connected" event may not have reached the store yet (single-writer rule,
   * #1234), but a resolved connect request means the backend is connected.
   */
  connectedAgentIds: ReadonlySet<string>;
}

/** The store actions and state a preparation reads. */
export type LaunchPrepStore = Pick<
  AppState,
  "credentialStoreStatus" | "requestUnlock" | "connectRemoteAgent" | "refreshAgentSessions"
>;

/** Every tab def the groups hold, across all their leaves. */
function allTabDefs(tabGroups: readonly WorkspaceTabGroupDef[]): WorkspaceTabDef[] {
  return tabGroups.flatMap((g) => getWorkspaceLeaves(g.layout).flatMap((leaf) => leaf.tabs));
}

/** The ids of the saved connections the groups' tabs reference. */
export function referencedConnectionIds(tabGroups: readonly WorkspaceTabGroupDef[]): Set<string> {
  return new Set(
    allTabDefs(tabGroups)
      .map((tab) => tab.connectionRef)
      .filter((id): id is string => Boolean(id))
  );
}

/** Whether a saved connection reads a stored secret: the Save box decides (#6963). */
function readsStoredSecret(conn: SavedConnection): boolean {
  const authMethod = readConfigString(conn.config, "authMethod");
  const savePassword = readConfigBoolean(conn.config, "savePassword");
  const credentialRef = readConfigString(conn.config, "credentialRef");
  return (
    (authMethod === "password" || authMethod === "key") &&
    (savePassword === true || Boolean(credentialRef))
  );
}

/**
 * Resolve the stored secrets of the referenced connections and inject them
 * into their configs, so a tab connects without the backend prompting. A
 * connection with no stored secret is returned unchanged.
 */
export async function resolveStoredCredentials(
  connections: readonly SavedConnection[],
  referencedIds: ReadonlySet<string>
): Promise<SavedConnection[]> {
  return Promise.all(
    connections.map(async (conn) => {
      if (!referencedIds.has(conn.id)) return conn;
      const authMethod = readConfigString(conn.config, "authMethod");
      if (!authMethod) return conn;
      const resolution = await resolveConnectionCredential(
        conn.id,
        authMethod,
        readConfigBoolean(conn.config, "savePassword"),
        readConfigString(conn.config, "credentialRef"),
        conn.sourceFile
      );
      if (!resolution.usedStoredCredential || !resolution.password) return conn;
      return {
        ...conn,
        config: {
          ...conn.config,
          config: { ...conn.config.config, password: resolution.password },
        },
      };
    })
  );
}

/**
 * The agent context tabs resolve against: an agent counts as connected when
 * the store says so or when a launch preparation just connected it.
 */
export function launchAgentContext(connectedAgentIds: ReadonlySet<string>): AgentContext {
  const view = currentAgentsView();
  return {
    agents: view.remoteAgents.map((a) => ({
      id: a.id,
      name: a.name,
      connected: a.connectionState === "connected" || connectedAgentIds.has(a.id),
    })),
    definitions: view.agentDefinitions,
  };
}

/**
 * Prepare `tabGroups` for opening: unlock, connect agents, resolve stored
 * secrets. `null` when the user declined to unlock the credential store: the
 * launch opens nothing.
 */
export async function prepareWorkspaceLaunch(
  tabGroups: readonly WorkspaceTabGroupDef[],
  get: () => LaunchPrepStore
): Promise<PreparedWorkspaceLaunch | null> {
  const tabDefs = allTabDefs(tabGroups);

  // Disconnected agents referenced by agentRef tabs that use stored credentials.
  const referencedAgentIds = new Set(
    tabDefs.map((t) => t.agentRef?.agentId).filter((id): id is string => Boolean(id))
  );
  const agentsNeedingCreds = currentAgentsView().remoteAgents.filter((agent) => {
    if (!referencedAgentIds.has(agent.id)) return false;
    if (agent.connectionState === "connected") return false;
    // The Save box decides whether a stored secret is read (#6977).
    return (
      (agent.config.authMethod === "password" || agent.config.authMethod === "key") &&
      (agent.config.savePassword === true || Boolean(agent.config.credentialRef))
    );
  });

  // Unlock a locked store once, up front, so every tab can connect right after
  // it rather than failing and prompting on its own.
  const referencedIds = referencedConnectionIds(tabGroups);
  const credStatus = get().credentialStoreStatus;
  if (credStatus?.mode === "master_password" && credStatus.status === "locked") {
    const needsStoredSecret =
      agentsNeedingCreds.length > 0 ||
      currentConnectionsView().connections.some(
        (conn) => referencedIds.has(conn.id) && readsStoredSecret(conn)
      );
    if (needsStoredSecret && !(await get().requestUnlock())) return null;
  }

  // Connect the agents. `connectRemoteAgent` does not write `connectionState`
  // (single-writer rule, #1234); the async `agent-state-change` event does, and
  // it may not have landed when this returns. So the set of agents whose
  // connect resolved is what the build counts as connected.
  const connectedAgentIds = new Set<string>();
  await Promise.all(
    agentsNeedingCreds.map(async (agent) => {
      try {
        const resolution = await resolveConnectionCredential(
          agent.id,
          agent.config.authMethod,
          agent.config.savePassword === true,
          agent.config.credentialRef
        );
        const password =
          resolution.usedStoredCredential && resolution.password ? resolution.password : undefined;
        await get().connectRemoteAgent(agent.id, password);
        connectedAgentIds.add(agent.id);
      } catch (err) {
        // The failure shows as agent-error tabs; keep the cause, which those
        // tabs do not carry (#4520).
        frontendLog(
          "workspace",
          `restore: agent ${agent.id} did not connect: ${errorMessage(err)}`
        );
      }
    })
  );
  // Load the connected agents' sessions and definitions now, so their tabs
  // resolve: the event-driven refresh is fire-and-forget and may not have run.
  await Promise.all([...connectedAgentIds].map((id) => get().refreshAgentSessions(id)));

  const connections = await resolveStoredCredentials(
    currentConnectionsView().connections,
    referencedIds
  );
  return { connections, connectedAgentIds };
}
