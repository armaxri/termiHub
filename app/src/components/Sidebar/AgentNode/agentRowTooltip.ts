/**
 * The tooltips of an agent's connection and session rows (#9895): the shared
 * connection-row recipe (`connectionRowTooltip`), so a row on an agent answers
 * "what is this?" with the same lines and words as a saved connection row,
 * never with a raw session-type or status id.
 */
import type { AgentDefinitionInfo, AgentSessionInfo } from "@/services/api";
import { connectionStateWord, processExitedWord } from "@/utils/connectionStateCopy";
import { persistentRunStateLabel } from "@/utils/statusLabel";
import { connectionRowTitle, connectionRowTooltip } from "../connectionRowTooltip";
import { agentSessionStatusLabel } from "./agentRowPresentation";

/**
 * How a listed session ended: its tab is disconnected (#7484), or its process
 * exited (#7495).
 */
export type AgentSessionEnd = "disconnected" | "exited";

/**
 * A saved connection's row on an agent: its name, then its type with the
 * target it opens (`Local · Bash`, `Serial · /dev/ttyUSB0`), then
 * "Background session" when it starts one. `typeName` is the type registry's
 * display name, for a type without a short badge.
 */
export function agentDefinitionRowTitle(
  definition: AgentDefinitionInfo,
  typeName?: string | null
): string {
  return connectionRowTitle(
    definition.name,
    connectionRowTooltip({
      type: definition.sessionType,
      config: definition.config,
      typeName,
      background: definition.persistent,
    })
  );
}

/**
 * The state word of a listed session, the word its row shows: the ended tab's
 * word, "Process exited" for a session whose process ended, "Running" for a
 * live one, and any other status as a capitalized word.
 */
export function agentSessionStateWord(status: string, ended: AgentSessionEnd | null): string {
  if (ended === "disconnected") return connectionStateWord("ended");
  if (ended === "exited" || status === "exited") return processExitedWord();
  if (status === "running") return persistentRunStateLabel("running");
  return agentSessionStatusLabel(status);
}

/**
 * A session's row on an agent: its label, its state word, then its type, as
 * a saved connection row says the type.
 */
export function agentSessionRowTitle(
  session: AgentSessionInfo,
  label: string,
  ended: AgentSessionEnd | null
): string {
  return connectionRowTitle(
    label,
    connectionRowTooltip({
      type: session.type,
      state: agentSessionStateWord(session.status, ended),
    })
  );
}
