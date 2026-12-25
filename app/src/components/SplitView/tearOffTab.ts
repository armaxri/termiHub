/**
 * Where a torn-off tab goes (#7059).
 *
 * A tab released outside its window (#4916) used to always open a new
 * default-size window at the OS's spot. Now the release point decides:
 *
 * - over another termiHub window: the tab moves into that window;
 * - over empty desktop: a new window opens under the pointer;
 * - the only tab of a secondary window over empty desktop: that window itself
 *   moves to the pointer.
 *
 * A hand-off goes through `moveTabToWindow`, the same move as the menu's
 * "Move to window ▸": it focuses the destination and closes a secondary window
 * the move emptied (#8682), for both gestures alike.
 */
import type { ClientPoint, MoveWindowTarget } from "@/types/window";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/** What a tear-off does. */
export type TearOffPlan =
  | { kind: "handOff"; label: string }
  | { kind: "moveWindow" }
  | { kind: "newWindow" };

/**
 * Decide a tear-off from the window under the release point (`null` for empty
 * desktop) and whether the tab is the only tab of a secondary window.
 */
export function planTearOff(targetLabel: string | null, onlyTabOfSecondary: boolean): TearOffPlan {
  if (targetLabel) return { kind: "handOff", label: targetLabel };
  return onlyTabOfSecondary ? { kind: "moveWindow" } : { kind: "newWindow" };
}

/** The window and store operations a tear-off needs; injected for tests. */
export interface TearOffOps {
  /** The other termiHub window under the point, or `null`. */
  windowAtDropPoint: (point: ClientPoint) => Promise<string | null>;
  moveTabToWindow: (tabId: string, fromPanelId: string, target: MoveWindowTarget) => Promise<void>;
  /** Move this window under the point. */
  moveWindowToDropPoint: (point: ClientPoint) => Promise<void>;
  /** Whether this is a secondary (not the main) window. */
  isSecondaryWindow: () => boolean;
  /** How many tabs this window holds across all its groups. */
  windowTabCount: () => number;
}

/** Tear `tabId` off at `dropPoint` (viewport coordinates). */
export async function tearOffTab(
  tabId: string,
  fromPanelId: string,
  dropPoint: ClientPoint,
  ops: TearOffOps
): Promise<void> {
  let target: string | null = null;
  try {
    target = await ops.windowAtDropPoint(dropPoint);
  } catch (err) {
    // Without the lookup the tab still tears off, into a new window.
    frontendLog("multi_window", `window lookup at drop point failed: ${errorMessage(err)}`);
  }
  const onlyTabOfSecondary = ops.isSecondaryWindow() && ops.windowTabCount() === 1;
  const plan = planTearOff(target, onlyTabOfSecondary);

  switch (plan.kind) {
    case "handOff":
      await ops.moveTabToWindow(tabId, fromPanelId, { kind: "existing", label: plan.label });
      break;
    case "moveWindow":
      try {
        await ops.moveWindowToDropPoint(dropPoint);
      } catch (err) {
        frontendLog("multi_window", `moving window to drop point failed: ${errorMessage(err)}`);
      }
      break;
    case "newWindow":
      await ops.moveTabToWindow(tabId, fromPanelId, { kind: "new", at: dropPoint });
      break;
  }
}
