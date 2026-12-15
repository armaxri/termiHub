import {
  captureNeighborFocus,
  rescueFocusAfterRemoval,
  type FocusRescue,
  type FocusTarget,
} from "@/utils/treeRowKeys";

/** Each sidebar monitor row's keyboard entry: its Open button (#4349). */
const ROW_ENTRY = '[data-testid^="monitor-open-"]';
/** The Monitors heading, where focus goes once no row is left. */
export const MONITORS_HEADING = '[data-testid="network-monitors-heading"]';

/**
 * After deleting monitor `id` from the sidebar (#6850), keep focus in the
 * list as the connection tree does: on the next row's Open button, else the
 * previous one's, else the Monitors heading. Returns the running rescue, or
 * `null` when the row is not rendered.
 */
export function rescueMonitorFocus(section: HTMLElement, id: string): FocusRescue | null {
  const entry = section.querySelector<HTMLElement>(`[data-testid="monitor-open-${id}"]`);
  if (!entry) return null;
  const neighbor = captureNeighborFocus(entry, ROW_ENTRY, section);
  const target: FocusTarget = Object.assign(
    () => neighbor() ?? section.querySelector<HTMLElement>(MONITORS_HEADING),
    { row: neighbor.row, scope: neighbor.scope }
  );
  return rescueFocusAfterRemoval(target);
}
