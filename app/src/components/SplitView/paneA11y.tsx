import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { PanelNode } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";

/**
 * Accessible names for split panes, their session tab lists, the tab ↔
 * tabpanel link and the terminal inputs (#6594). With two or more panes a
 * screen reader user needs to hear which pane and which session they are in;
 * with one pane everything stays as quiet as before.
 */

/** Where a pane sits among its group's panes, in reading order. */
export interface PanePosition {
  /** Zero-based index among the group's panes. */
  index: number;
  /** How many panes the group has. */
  count: number;
}

const SINGLE_PANE: PanePosition = { index: 0, count: 1 };

/** The pane's name, "Pane 2 of 3"; `null` with one pane, which stays unnamed. */
export function paneLabel({ index, count }: PanePosition): string | null {
  return count > 1 ? `Pane ${index + 1} of ${count}` : null;
}

/** A pane's session tab list name: "Sessions in pane 2", or "Open sessions" alone. */
export function tabListLabel({ index, count }: PanePosition): string {
  return count > 1 ? `Sessions in pane ${index + 1}` : "Open sessions";
}

/** The DOM id of a session tab (`role="tab"`). */
export function sessionTabId(tabId: string): string {
  return `session-tab-${tabId}`;
}

/** The DOM id of a session tab's panel (`role="tabpanel"`). */
export function sessionTabPanelId(tabId: string): string {
  return `session-tabpanel-${tabId}`;
}

/** The name of a terminal's input, after its session: "Terminal: prod-db". */
export function terminalInputLabel(title: string): string {
  return `Terminal: ${title}`;
}

/**
 * The name of the resize handle between two children of a split. Two panes
 * side by side are named by number; a handle next to a nested split, whose
 * side holds several panes, is named generically.
 */
export function separatorLabel(
  before: PanelNode,
  after: PanelNode,
  positions: ReadonlyMap<string, PanePosition>
): string {
  const a = before.type === "leaf" ? positions.get(before.id) : undefined;
  const b = after.type === "leaf" ? positions.get(after.id) : undefined;
  if (a && b) return `Resize pane ${a.index + 1} and pane ${b.index + 1}`;
  return "Resize panes";
}

/** Each pane of `root`, by panel id, with its position in reading order. */
export function panePositions(root: PanelNode): Map<string, PanePosition> {
  const leaves = getAllLeaves(root);
  return new Map(leaves.map((leaf, index) => [leaf.id, { index, count: leaves.length }]));
}

const PanePositionsContext = createContext<ReadonlyMap<string, PanePosition>>(new Map());

/** Provides the pane positions of one tab group's panel tree. */
export function PanePositionsProvider({
  root,
  children,
}: {
  root: PanelNode;
  children: ReactNode;
}) {
  const positions = useMemo(() => panePositions(root), [root]);
  return (
    <PanePositionsContext.Provider value={positions}>{children}</PanePositionsContext.Provider>
  );
}

/** Every pane's position in the current group. */
export function usePanePositions(): ReadonlyMap<string, PanePosition> {
  return useContext(PanePositionsContext);
}

/** This pane's position; a single pane when rendered outside a split view. */
export function usePanePosition(panelId: string): PanePosition {
  return usePanePositions().get(panelId) ?? SINGLE_PANE;
}
