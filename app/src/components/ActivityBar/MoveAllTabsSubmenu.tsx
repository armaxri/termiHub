import { AppWindow } from "lucide-react";
import { MenuSub, MenuSubContent, MenuSubTrigger } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { WindowPickerItems } from "@/components/Terminal/WindowPickerItems";
import { collectWindowTabs } from "@/store/layoutHelpers";
import { useAppStore } from "@/store/appStore";
import type { WindowInfo } from "@/types/window";
import { buildWindowPickerEntries } from "@/utils/windowPicker";

/** Props for {@link MoveAllTabsSubmenu}. */
export interface MoveAllTabsSubmenuProps {
  /** The open windows, read when the gear menu opened. */
  windows: WindowInfo[];
}

/**
 * The gear menu's "Move all tabs to window ▸" (#8698): merge this window into
 * a new one or another open one. Its rows are the tab menu's "Move to window ▸"
 * rows. Hidden while this window holds no tab.
 */
export function MoveAllTabsSubmenu({ windows }: MoveAllTabsSubmenuProps) {
  const hasTabs = useAppStore((s) => collectWindowTabs(s).length > 0);
  const windowLabel = useAppStore((s) => s.windowLabel);
  const moveAllTabsToWindow = useAppStore((s) => s.moveAllTabsToWindow);
  if (!hasTabs) return null;
  return (
    <MenuSub>
      <MenuSubTrigger data-testid="settings-menu-move-all-tabs">
        <AppWindow size={ICON_SIZE.sm} />
        Move all tabs to window
      </MenuSubTrigger>
      <MenuSubContent data-testid="settings-menu-move-all-tabs-submenu">
        <WindowPickerItems
          entries={buildWindowPickerEntries(windows, windowLabel)}
          onNewWindow={() => void moveAllTabsToWindow({ kind: "new" })}
          onPickWindow={(label) => void moveAllTabsToWindow({ kind: "existing", label })}
          testIdPrefix="settings-menu-move-all-tabs"
        />
      </MenuSubContent>
    </MenuSub>
  );
}
