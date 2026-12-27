/**
 * The agent's own feature switches (#9472): **Docker sessions**, **File
 * browser (SFTP)** and **System monitoring** on the remote agent editor's
 * Agent page (`AgentSettings.enableDocker` / `enableFileBrowser` /
 * `enableMonitoring`).
 *
 * {@link agentFeatureEnabled} is the one place the desktop reads them: every
 * surface that offers one of these features for an agent asks it, so a switch
 * turned off on the agent takes effect everywhere at once. The agent itself
 * also refuses a Docker `connection.create` while Docker is off, so an older
 * desktop cannot bypass the switch.
 */
import type { AgentSettings, ConnectionTypeInfo } from "@/types/connection";
import type { ConnectionConfig } from "@/types/terminal";
import { readConfigString } from "@/utils/connectionConfigFields";

/** A feature an agent can turn off for itself. */
export type AgentFeature = "docker" | "fileBrowser" | "monitoring";

/** The `AgentSettings` field that switches each {@link AgentFeature}. */
const FEATURE_FIELD = {
  docker: "enableDocker",
  fileBrowser: "enableFileBrowser",
  monitoring: "enableMonitoring",
} as const satisfies Record<AgentFeature, keyof AgentSettings>;

/** The part of a remote agent the feature gate reads. */
export interface AgentFeatureSource {
  agentSettings?: Partial<Pick<AgentSettings, (typeof FEATURE_FIELD)[AgentFeature]>> | null;
}

/**
 * The reason line where the user reaches for a feature the agent turned off,
 * shown with an **Edit agent** action that opens the agent's settings.
 */
export const AGENT_FEATURE_OFF_REASON = "Turned off in this agent's settings.";

/** The label of the action that opens the agent's settings from that reason line. */
export const EDIT_AGENT_LABEL = "Edit agent";

/** The agent's Docker session type id, hidden while Docker is off. */
export const AGENT_DOCKER_TYPE_ID = "docker";

/**
 * Whether `agent` has `feature` turned on. A switch is on unless the agent's
 * settings say `false`: an unknown agent, or settings saved before the switch
 * existed, keep the feature, as the agent's own defaults do.
 */
export function agentFeatureEnabled(
  agent: AgentFeatureSource | null | undefined,
  feature: AgentFeature
): boolean {
  return agent?.agentSettings?.[FEATURE_FIELD[feature]] !== false;
}

/** The id of the agent hosting a `remote-session` tab's config, or `undefined`. */
export function agentIdOfConfig(config: ConnectionConfig | undefined): string | undefined {
  if (!config || config.type !== "remote-session") return undefined;
  return readConfigString(config, "agentId") || undefined;
}

/**
 * The agent's connection types the user may pick for a new connection: its
 * Docker type is left out while the agent's Docker switch is off. `keepTypeId`
 * (the type an existing connection already has) always stays, so editing it
 * never loses its selection.
 */
export function agentPickableTypes<T extends Pick<ConnectionTypeInfo, "typeId">>(
  types: readonly T[],
  agent: AgentFeatureSource | null | undefined,
  keepTypeId?: string
): T[] {
  if (agentFeatureEnabled(agent, "docker")) return [...types];
  return types.filter((t) => t.typeId !== AGENT_DOCKER_TYPE_ID || t.typeId === keepTypeId);
}
