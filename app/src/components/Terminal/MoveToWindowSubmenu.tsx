import { AppWindow } from "lucide-react";
import { MenuSub, MenuSubContent, MenuSubTrigger } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { WindowInfo } from "@/types/window";
import { buildWindowPickerEntries } from "@/utils/windowPicker";
import { WindowPickerItems } from "./WindowPickerItems";

/** Props for {@link MoveToWindowSubmenu}. */
export interface MoveToWindowSubmenuProps {
  /** The trigger's words: "Move to window", "Move group to window", … */
  label: string;
  /**
   * The menu's test-id prefix: the trigger is `<prefix>`, the submenu
   * `<prefix>-submenu`, "New window" `<prefix>-new` and each window
   * `<prefix>-<label>`.
   */
  testIdPrefix: string;
  /** Open windows, listed by {@link buildWindowPickerEntries}. */
  windows: readonly WindowInfo[];
  /** The window the menu opened in: listed, disabled, as "current". */
  currentWindowLabel: string | null;
  /** Move into a brand-new window. */
  onMoveToNewWindow: () => void;
  /** Move into the existing window `label`. */
  onMoveToWindow: (label: string) => void;
  /** The key shown on "New window", when the move has one. */
  newWindowShortcut?: string | null;
}

/**
 * The one "Move … to window ▸" submenu (#8685, #8698): a trigger and the
 * {@link WindowPickerItems} rows. The tab menu's move of one tab and of its
 * whole panel, the tab-group chip's move of the group and the gear menu's
 * "Move all tabs to window" all render it, so they read and behave the same.
 */
export function MoveToWindowSubmenu({
  label,
  testIdPrefix,
  windows,
  currentWindowLabel,
  onMoveToNewWindow,
  onMoveToWindow,
  newWindowShortcut = null,
}: MoveToWindowSubmenuProps) {
  return (
    <MenuSub>
      <MenuSubTrigger data-testid={testIdPrefix}>
        <AppWindow size={ICON_SIZE.sm} /> {label}
      </MenuSubTrigger>
      <MenuSubContent data-testid={`${testIdPrefix}-submenu`}>
        <WindowPickerItems
          entries={buildWindowPickerEntries(windows, currentWindowLabel)}
          onNewWindow={onMoveToNewWindow}
          onPickWindow={onMoveToWindow}
          testIdPrefix={testIdPrefix}
          newWindowShortcut={newWindowShortcut}
        />
      </MenuSubContent>
    </MenuSub>
  );
}
