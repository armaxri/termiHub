import { MENU_COLLISION_PADDING } from "@/components/ui/menuPlacement";

/** The gap the kinds menu opens under, its row and the dialog body, in px. */
export interface AddBelowGeometry {
  /** Top of the row whose "Add step below…" asked. */
  rowTop: number;
  /** Bottom of the gap's marker, the menu's anchor. */
  gapBottom: number;
  /** Top and bottom of the scrolling dialog body, the menu's boundary. */
  bodyTop: number;
  bodyBottom: number;
  /** The menu's full height, uncapped. */
  menuHeight: number;
}

/** The menu's offset from its anchor (`sideOffset` of the add-step menu). */
const MENU_SIDE_OFFSET = 4;

/**
 * How far to scroll the dialog body down so the "Add step below…" kinds open
 * under the gap without covering the row they add below (#8299). Without room
 * there the menu flips above the gap, over that row; a footer status line on
 * its own row (#9665) leaves the body that much shorter at the minimum window.
 * Never scrolls the row itself out of view: `0` when the menu fits already.
 */
export function addBelowScroll({
  rowTop,
  gapBottom,
  bodyTop,
  bodyBottom,
  menuHeight,
}: AddBelowGeometry): number {
  const room = bodyBottom - MENU_COLLISION_PADDING - (gapBottom + MENU_SIDE_OFFSET);
  if (menuHeight <= room) return 0;
  return Math.max(0, Math.min(menuHeight - room, rowTop - bodyTop - MENU_COLLISION_PADDING));
}
