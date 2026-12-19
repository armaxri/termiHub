import {
  captureNeighborFocus,
  rescueFocusAfterRemoval,
  type FocusRescue,
  type FocusTarget,
} from "@/utils/treeRowKeys";

/** Each sidebar monitor row, its own keyboard entry (#4349, #8114). */
const ROW_ENTRY = '[data-testid^="monitor-row-"]';
/** The Monitors heading, where focus goes once no row is left. */
export const MONITORS_HEADING = '[data-testid="network-monitors-heading"]';

/**
 * After deleting monitor `id` from the sidebar (#6850), keep focus in the
 * list as the connection tree does: on the next row, else the
 * previous one, else the Monitors heading. Returns the running rescue, or
 * `null` when the row is not rendered.
 */
export function rescueMonitorFocus(section: HTMLElement, id: string): FocusRescue | null {
  const entry = section.querySelector<HTMLElement>(`[data-testid="monitor-row-${id}"]`);
  if (!entry) return null;
  const neighbor = captureNeighborFocus(entry, ROW_ENTRY, section);
  const target: FocusTarget = Object.assign(
    () => neighbor() ?? section.querySelector<HTMLElement>(MONITORS_HEADING),
    { row: neighbor.row, scope: neighbor.scope }
  );
  return rescueFocusAfterRemoval(target);
}
