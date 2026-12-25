import { Tooltip } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { getActionAccelerator } from "@/services/keybindings";
import { resetTerminalTextSize } from "@/services/terminalTextSize";
import { t, tf } from "@/i18n/catalog";

/** Props of {@link TabTextSizeBadge}. */
export interface TabTextSizeBadgeProps {
  tabId: string;
}

/**
 * Marks a terminal tab whose text size differs from the setting (#8835): the
 * size ("13 px") stays on the tab after the level chip fades, so a tab that
 * looks small or large shows why. The tooltip names the reset shortcut; a
 * click resets, like the recording badge's pointer shortcut. Keyboard users
 * reset from the shortcut or the tab's menu. Nothing shows while the tab
 * follows the setting.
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
    <Tooltip content={`${description}. ${t("terminal.textSize.badgeClick")}`} side="bottom">
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- a pointer shortcut on a labelled image inside role="tab" (no nested control); keyboard users reset with the shortcut or the tab's menu */}
      <span
        className="tab__text-size-badge"
        role="img"
        aria-label={description}
        onClick={(e) => {
          e.stopPropagation();
          resetTerminalTextSize(tabId);
        }}
        data-testid={`tab-text-size-badge-${tabId}`}
      >
        {tf("terminal.textSize.badge", { size })}
      </span>
    </Tooltip>
  );
}
