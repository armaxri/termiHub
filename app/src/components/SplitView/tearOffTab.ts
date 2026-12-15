/**
 * Where a torn-off tab goes (#7059).
 *
 * A tab released outside its window (#4916) used to always open a new
 * default-size window at the OS's spot. Now the release point decides:
 *
 * - over another termiHub window: the tab moves into that window;
 * - over empty desktop: a new window opens under the pointer;
 * - the only tab of a secondary window: that window itself moves to the
 *   pointer, or closes once its tab joined another window.
 *
 * The keyboard and menu paths ("Move to window ▸") are unchanged.
 */
import type { ClientPoint, MoveWindowTarget } from "@/types/window";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/** What a tear-off does. */
export type TearOffPlan =
  | { kind: "handOff"; label: string; closeSource: boolean }
  | { kind: "moveWindow" }
  | { kind: "newWindow" };

/**
 * Decide a tear-off from the window under the release point (`null` for empty
 * desktop) and whether the tab is the only tab of a secondary window.
 */
export function planTearOff(targetLabel: string | null, onlyTabOfSecondary: boolean): TearOffPlan {
  if (targetLabel) return { kind: "handOff", label: targetLabel, closeSource: onlyTabOfSecondary };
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
  /** Close this window through its normal close path. */
  closeWindow: () => Promise<void>;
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
      // Close only once the tab really left: a failed hand-off keeps it here.
      if (plan.closeSource && ops.windowTabCount() === 0) await ops.closeWindow();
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
