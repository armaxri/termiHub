import { useCallback, useMemo, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listWindows } from "@/services/api";
import type { WindowInfo } from "@/types/window";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/** The window list a "Move … to window ▸" picker shows (#1901, #8685, #8698). */
export interface MoveToWindowPicker {
  /** The open windows, as last read. Empty until a menu first opened. */
  windows: WindowInfo[];
  /** This window's label, or `null` outside a Tauri window. */
  currentWindowLabel: string | null;
  /**
   * A menu's `onOpenChange` (or a palette's open flag): reads the window list
   * again as it opens. Stable across renders.
   */
  refreshOnOpen: (open: boolean) => void;
}

/**
 * The open windows for "Move to window ▸", read each time a menu offering it
 * opens: windows live in separate JS contexts and open or close without
 * telling this one. Every picker shares it: the tab strip, the tab-group chips
 * (#8685), the gear menu and the command palette (#8698).
 */
export function useMoveToWindowPicker(): MoveToWindowPicker {
  const [windows, setWindows] = useState<WindowInfo[]>([]);
  const currentWindowLabel = useMemo(() => {
    try {
      return getCurrentWindow().label;
    } catch {
      return null;
    }
  }, []);
  const refreshOnOpen = useCallback((open: boolean) => {
    if (!open) return;
    Promise.resolve()
      .then(() => listWindows())
      .then((list) => setWindows(list ?? []))
      .catch((err: unknown) =>
        frontendLog("multi_window", `listWindows failed: ${errorMessage(err)}`)
      );
  }, []);
  return { windows, currentWindowLabel, refreshOnOpen };
}
