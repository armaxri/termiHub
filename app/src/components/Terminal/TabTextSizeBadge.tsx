import { useAppStore } from "@/store/appStore";
import { getActionAccelerator } from "@/services/keybindings";
import { baseTerminalTextSize, resetTerminalTextSizeWithUndo } from "@/services/terminalTextSize";
import { tf } from "@/i18n/catalog";
import { TabBadgeMenu } from "./TabBadgeMenu";

/** Props of {@link TabTextSizeBadge}. */
export interface TabTextSizeBadgeProps {
  tabId: string;
}

/**
 * Marks a terminal tab whose text size differs from the setting (#8835): the
 * size ("13 px") stays on the tab after the level chip fades, so a tab that
 * looks small or large shows why. The tooltip names the reset shortcut. A
 * click selects the tab and opens the shared badge menu (#9033), whose
 * "Reset to 13 px" resets with Undo. Nothing shows while the tab follows the
 * setting.
 */
export function TabTextSizeBadge({ tabId }: TabTextSizeBadgeProps) {
  const size = useAppStore((s) => s.tabTextSize[tabId]);
  if (size == null) return null;
  const accelerator = getActionAccelerator("reset-terminal-text");
  const description = [
    tf("terminal.textSize.level", { size }),
    accelerator ? tf("terminal.textSize.resetHint", { accelerator }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <TabBadgeMenu
      label={description}
      tooltip={description}
      className="tab__text-size-badge"
      testId={`tab-text-size-badge-${tabId}`}
      action={{
        label: tf("terminal.textSize.resetTo", { size: baseTerminalTextSize(tabId) }),
        onSelect: () => resetTerminalTextSizeWithUndo(tabId),
      }}
    >
      {tf("terminal.textSize.badge", { size })}
    </TabBadgeMenu>
  );
}
