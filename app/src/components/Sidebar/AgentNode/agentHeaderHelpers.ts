/**
 * Helpers for an agent's header row: its tooltip text, and the DOM selectors
 * that find agent headers for focus rescue.
 */
import { RemoteAgentDefinition } from "@/types/connection";
import { t, tf } from "@/i18n/catalog";
import { rowTooltip } from "@/utils/rowTooltip";

/** An unverified install's line, unless the mark's words already say it (#8251). */
function unverifiedFact(
  agent: Pick<RemoteAgentDefinition, "unverifiedInstall">,
  state: string | null
): string | null {
  if (!agent.unverifiedInstall) return null;
  const said = t("agent.unverified.description");
  return state?.includes(said) ? null : said;
}

/**
 * The agent header's tooltip lines under its name (#5770, #8199), the shared
 * row-tooltip recipe: what its mark says, then the user's description, an
 * unverified install (said once, when the mark does not say it), the
 * address and the agent version.
 */
export function agentHeaderDetails(
  agent: Pick<RemoteAgentDefinition, "description" | "config" | "unverifiedInstall">,
  state: string | null,
  version?: string
): string[] {
  return rowTooltip({
    state,
    facts: [
      agent.description,
      unverifiedFact(agent, state),
      tf("agent.tooltip.address", {
        user: agent.config.username,
        host: agent.config.host,
        port: agent.config.port,
      }),
      version ? tf("agent.tooltip.version", { version }) : null,
    ],
  });
}

/**
 * The agent header's whole tooltip, a line each: the name, then
 * {@link agentHeaderDetails}.
 */
export function agentHeaderTooltipLines(
  agent: Pick<RemoteAgentDefinition, "name" | "description" | "config" | "unverifiedInstall">,
  state: string | null,
  version?: string
): string[] {
  return [agent.name, ...agentHeaderDetails(agent, state, version)];
}

/** Class of an agent header's row wrapper (the shared list row's). */
export const AGENT_HEADER_CLASS = "agent-header";
/** The data attribute naming the agent on its header's row button. */
export const AGENT_ROW_ATTRIBUTE = "data-agent-row";
/** Every agent header in the Remote Agents section. */
export const AGENT_HEADER_SELECTOR = `.${AGENT_HEADER_CLASS}`;
/** Every agent header's row button (its focusable control), in section order. */
export const AGENT_ROW_SELECTOR = `[${AGENT_ROW_ATTRIBUTE}]`;

/**
 * The list holding every agent header — the focus-rescue scope of an agent
 * delete (#5248): the Remote Agents list (`data-agent-list`), or the element
 * the agent node is rendered into when it stands alone. Never the document, or
 * the rescue would land on an unrelated header.
 */
export function agentListScope(header: HTMLElement): Element | undefined {
  return (
    header.closest("[data-agent-list]") ??
    header.closest('[data-testid^="agent-node-"]')?.parentElement ??
    undefined
  );
}
