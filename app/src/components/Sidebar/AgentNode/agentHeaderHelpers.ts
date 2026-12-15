/**
 * Helpers for an agent's header row: its tooltip text and placement, and the
 * DOM selectors that find agent headers for focus rescue.
 */
import { RemoteAgentDefinition } from "@/types/connection";
import { tf } from "@/i18n/catalog";

/**
 * The agent header's hover help (#5770): the name, then the address and the
 * agent version. The header itself shows only the name, the state dot and a
 * version badge when an update needs attention. Shown in the shared tooltip,
 * leading with the full name (#6466).
 */
export function agentHeaderTooltipLines(
  agent: Pick<RemoteAgentDefinition, "name" | "config">,
  version?: string
): string[] {
  const lines = [
    agent.name,
    tf("agent.tooltip.address", {
      user: agent.config.username,
      host: agent.config.host,
      port: agent.config.port,
    }),
  ];
  if (version) lines.push(tf("agent.tooltip.version", { version }));
  return lines;
}

/** {@link agentHeaderTooltipLines} as one text, a line each. */
export function agentHeaderTooltip(
  agent: Pick<RemoteAgentDefinition, "name" | "config">,
  version?: string
): string {
  return agentHeaderTooltipLines(agent, version).join("\n");
}

/** Gap in px between the agent header's end and its tooltip. */
export const AGENT_TOOLTIP_GAP = 6;

/**
 * How far the agent header's tooltip sits from its name: beside the header's
 * end, so it never covers the header's actions or the rows below (#6063).
 */
export function distanceToHeaderEnd(name: HTMLElement | null): number {
  const header = name?.closest(".connection-list__group-header");
  if (!name || !header) return AGENT_TOOLTIP_GAP;
  const rest = header.getBoundingClientRect().right - name.getBoundingClientRect().right;
  return Math.max(0, rest) + AGENT_TOOLTIP_GAP;
}

/** Class of an agent header's expand/collapse toggle (its focusable control). */
export const AGENT_TOGGLE_CLASS = "connection-list__group-toggle";
/** Every agent header in the Remote Agents section. */
export const AGENT_HEADER_SELECTOR = ".connection-list__group-header--agent";
/** Every agent header's toggle, in section order. */
export const AGENT_TOGGLE_SELECTOR = `${AGENT_HEADER_SELECTOR} .${AGENT_TOGGLE_CLASS}`;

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
