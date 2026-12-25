import type React from "react";
import { AGENT_ROW_ATTRIBUTE } from "./agentHeaderHelpers";

/**
 * The arrow keys of the Remote agents section's one tree (#8593, WAI-ARIA APG
 * tree): its rows are every agent's header and, under an expanded connected
 * agent, the rows of that agent's connections tree, in the order shown. Up and
 * Down also cross into the saved-connections tree above it, as one list.
 */

/** The saved-connections tree's marker attribute. */
export const SAVED_TREE_ATTRIBUTE = "data-connection-tree";
/** The marker attribute of the element holding one agent's header and tree. */
export const AGENT_NODE_ATTRIBUTE = "data-agent-node";

const SECTION_SELECTOR = "[data-agent-list]";
const SECTION_ROW_SELECTOR = `[${AGENT_ROW_ATTRIBUTE}], [data-agent-tree] [role="treeitem"]`;

/** The section's rows in the order shown; empty when `from` is outside one. */
function sectionRows(from: Element): HTMLElement[] {
  const section = from.closest(SECTION_SELECTOR);
  return section ? Array.from(section.querySelectorAll<HTMLElement>(SECTION_ROW_SELECTOR)) : [];
}

/** The Connections sidebar that holds `from`. */
function sidebarOf(from: Element): Element | null {
  return from.closest(".connection-list");
}

function focusEl(el: HTMLElement | undefined | null): boolean {
  if (!el) return false;
  el.focus();
  return true;
}

/** Focus the last row of the saved-connections tree. */
function focusLastSavedRow(from: Element): boolean {
  const tree = sidebarOf(from)?.querySelector(`[${SAVED_TREE_ATTRIBUTE}="saved"]`);
  const rows = tree?.querySelectorAll<HTMLElement>('[role="treeitem"]');
  return focusEl(rows?.[rows.length - 1]);
}

/** Focus the Remote agents section's first row, from the saved tree's last row. */
export function focusFirstAgentRow(from: Element): boolean {
  const section = sidebarOf(from)?.querySelector(SECTION_SELECTOR);
  return focusEl(section?.querySelector<HTMLElement>(SECTION_ROW_SELECTOR));
}

/**
 * Focus the section row `delta` rows from `from`. Up from the first row goes
 * to the saved tree's last row. Returns whether focus moved.
 */
export function focusSectionNeighbor(from: HTMLElement, delta: -1 | 1): boolean {
  const rows = sectionRows(from);
  const index = rows.indexOf(from);
  if (index < 0) return false;
  const next = rows[index + delta];
  if (next) return focusEl(next);
  return delta < 0 ? focusLastSavedRow(from) : false;
}

/** Focus the section's first or last row. */
function focusSectionEdge(from: HTMLElement, edge: "first" | "last"): boolean {
  const rows = sectionRows(from);
  return focusEl(edge === "first" ? rows[0] : rows[rows.length - 1]);
}

/** Focus the header of the agent whose tree holds `from` (its parent row). */
export function focusAgentHeader(from: Element): boolean {
  const node = from.closest(`[${AGENT_NODE_ATTRIBUTE}]`);
  return focusEl(node?.querySelector<HTMLElement>(`[${AGENT_ROW_ATTRIBUTE}]`));
}

function plainKey(event: React.KeyboardEvent): boolean {
  return !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

/** What {@link handleAgentHeaderTreeKey} needs to know of the agent. */
export interface AgentHeaderTreeKeyContext {
  agentId: string;
  expanded: boolean;
  /** Expand or collapse the agent. */
  toggle: () => void;
}

/**
 * The tree keys of an agent's header row: Up/Down move through the section
 * (and up into the saved tree), Right expands or goes to the first child,
 * Left collapses, Home/End go to the section's first or last row. Returns
 * whether it handled the key.
 */
export function handleAgentHeaderTreeKey(
  event: React.KeyboardEvent<HTMLElement>,
  { agentId, expanded, toggle }: AgentHeaderTreeKeyContext
): boolean {
  if (!plainKey(event)) return false;
  const row = event.currentTarget;
  switch (event.key) {
    case "ArrowDown":
    case "ArrowUp":
      event.preventDefault();
      focusSectionNeighbor(row, event.key === "ArrowDown" ? 1 : -1);
      return true;
    case "ArrowRight": {
      event.preventDefault();
      if (!expanded) {
        toggle();
        return true;
      }
      const rows = sectionRows(row);
      const child = rows[rows.indexOf(row) + 1];
      if (child?.closest("[data-agent-tree]")?.getAttribute("data-agent-tree") === agentId) {
        child.focus();
      }
      return true;
    }
    case "ArrowLeft":
      event.preventDefault();
      if (expanded) toggle();
      return true;
    case "Home":
    case "End":
      if (sectionRows(row).length === 0) return false;
      event.preventDefault();
      focusSectionEdge(row, event.key === "Home" ? "first" : "last");
      return true;
    default:
      return false;
  }
}

/** Where a row sits in its agent's tree, for {@link handleAgentTreeEdgeKey}. */
export interface AgentTreeEdgeContext {
  /** The row's index among the tree's rows. */
  index: number;
  /** How many rows the tree shows. */
  count: number;
  /** The row has a parent folder in the tree. */
  hasParent: boolean;
  /** The row is an open folder (Left closes it instead). */
  openFolder: boolean;
}

/**
 * The keys of an agent tree's row that leave the tree (#8593): Up on its
 * first row and Left on a top-level row go to the agent's header, Down on its
 * last row goes on to the next agent, and Home/End go to the section's first
 * or last row. Returns whether it handled the key; every other key is the
 * tree's own.
 */
export function handleAgentTreeEdgeKey(
  event: React.KeyboardEvent,
  { index, count, hasParent, openFolder }: AgentTreeEdgeContext
): boolean {
  if (!plainKey(event)) return false;
  const row = event.currentTarget as HTMLElement;
  const leave = (move: () => boolean) => {
    event.preventDefault();
    move();
    return true;
  };
  switch (event.key) {
    case "ArrowUp":
      return index === 0 ? leave(() => focusAgentHeader(row)) : false;
    case "ArrowDown":
      return index === count - 1 ? leave(() => focusSectionNeighbor(row, 1)) : false;
    case "ArrowLeft":
      return !hasParent && !openFolder ? leave(() => focusAgentHeader(row)) : false;
    case "Home":
    case "End":
      if (sectionRows(row).length === 0) return false;
      return leave(() => focusSectionEdge(row, event.key === "Home" ? "first" : "last"));
    default:
      return false;
  }
}
