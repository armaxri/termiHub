import { useMemo, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listWindows } from "@/services/api";
import type { WindowInfo } from "@/types/window";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/** The window list a "Move … to window ▸" submenu shows (#1901, #8685). */
export interface MoveToWindowPicker {
  /** The open windows, as last read. Empty until a menu first opened. */
  windows: WindowInfo[];
  /** This window's label, or `null` outside a Tauri window. */
  currentWindowLabel: string | null;
  /** A context menu's `onOpenChange`: reads the window list again as it opens. */
  refreshOnOpen: (open: boolean) => void;
}

/**
 * The open windows for "Move to window ▸", read each time a menu offering it
 * opens: windows live in separate JS contexts and open or close without
 * telling this one. The tab strip and the tab-group chips share it (#8685).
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
  const refreshOnOpen = (open: boolean) => {
    if (!open) return;
    listWindows()
      .then((list) => setWindows(list ?? []))
      .catch((err) => frontendLog("multi_window", `listWindows failed: ${errorMessage(err)}`));
  };
  return { windows, currentWindowLabel, refreshOnOpen };
}
