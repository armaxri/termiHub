import { MoveToWindowSubmenu } from "@/components/Terminal/MoveToWindowSubmenu";
import { collectWindowTabs } from "@/store/layoutHelpers";
import { useAppStore } from "@/store/appStore";
import type { WindowInfo } from "@/types/window";

/** Props for {@link MoveAllTabsSubmenu}. */
export interface MoveAllTabsSubmenuProps {
  /** The open windows, read when the gear menu opened. */
  windows: readonly WindowInfo[];
}

/**
 * The gear menu's "Move all tabs to window ▸" (#8698): merge this window into
 * a new one or another open one. It is the tab menu's "Move to window ▸"
 * submenu. Hidden while this window holds no tab.
 */
export function MoveAllTabsSubmenu({ windows }: MoveAllTabsSubmenuProps) {
  const hasTabs = useAppStore((s) => collectWindowTabs(s).length > 0);
  const windowLabel = useAppStore((s) => s.windowLabel);
  const moveAllTabsToWindow = useAppStore((s) => s.moveAllTabsToWindow);
  if (!hasTabs) return null;
  return (
    <MoveToWindowSubmenu
      label="Move all tabs to window"
      testIdPrefix="settings-menu-move-all-tabs"
      windows={windows}
      currentWindowLabel={windowLabel}
      onMoveToNewWindow={() => void moveAllTabsToWindow({ kind: "new" })}
      onMoveToWindow={(label) => void moveAllTabsToWindow({ kind: "existing", label })}
    />
  );
}
