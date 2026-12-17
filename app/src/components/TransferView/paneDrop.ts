/** Where a transfer-pane row drag may land (#6643, #7911). */

import type { FileDropJudge } from "@/components/FileList";
import type { PaneSide } from "@/services/paneTransfer";

/** The pane a drag started in or a target belongs to, from its `origin`. */
export function paneSideOf(origin: string | undefined): PaneSide | null {
  return origin === "local" || origin === "remote" ? origin : null;
}

/**
 * The other pane and its folder rows take a pane-row drag. Drags inside one
 * pane do not move anything, so its own targets stay out of the drag.
 */
export const otherPaneOnly: FileDropJudge = (drag, drop) =>
  drag.origin !== drop.origin ? "valid" : null;
