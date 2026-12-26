/**
 * Broadcast panel-ring helper (#1957, epic #1954; roles since #9114).
 *
 * The ring a panel shows tracks its *visible* (active) tab's broadcast role,
 * decided once by {@link broadcastRoleOf}: the source gets the source ring
 * (ring + glow), a connected target the plain ring, a target that is not
 * connected a dashed ring, and everything else no ring.
 */

import type { BroadcastRole } from "./broadcastRole";

/** CSS modifier for the panel wrapper, or `""` when the panel is not participating. */
export type BroadcastPanelClass =
  | ""
  | "panel--broadcast-source"
  | "panel--broadcast-target"
  | "panel--broadcast-target panel--broadcast-offline";

/**
 * Resolve the broadcast ring class for the role of a panel's visible tab.
 *
 * @param role The visible tab's broadcast role (`none` for an empty panel).
 */
export function broadcastPanelClass(role: BroadcastRole): BroadcastPanelClass {
  switch (role) {
    case "source":
      return "panel--broadcast-source";
    case "target":
      return "panel--broadcast-target";
    case "target-offline":
      return "panel--broadcast-target panel--broadcast-offline";
    case "none":
      return "";
  }
}
