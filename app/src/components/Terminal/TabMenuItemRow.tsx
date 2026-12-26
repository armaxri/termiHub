import { MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { TabMenuItemEntry } from "./terminalTabMenuItems";

/** Props for {@link TabMenuItemRow}. */
export interface TabMenuItemRowProps {
  entry: TabMenuItemEntry;
}

/** One item row of a tab menu or of one of its submenus (#7928). */
export function TabMenuItemRow({ entry }: TabMenuItemRowProps) {
  const Icon = entry.icon;
  return (
    <MenuItem
      shortcut={entry.shortcut ?? undefined}
      disabledReason={entry.disabledReason}
      onSelect={() => entry.onSelect()}
      data-testid={entry.testId}
    >
      <Icon size={ICON_SIZE.sm} /> {entry.label}
    </MenuItem>
  );
}
