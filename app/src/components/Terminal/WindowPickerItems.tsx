import { AppWindow, Plus } from "lucide-react";
import { MenuItem, MenuSeparator } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { windowPickerHint, type WindowPickerEntry } from "@/utils/windowPicker";

/** Props for {@link WindowPickerItems}. */
export interface WindowPickerItemsProps {
  /** The windows, from `buildWindowPickerEntries`; the current one is shown disabled. */
  entries: readonly WindowPickerEntry[];
  /** Move into a new window. */
  onNewWindow: () => void;
  /** Move into the existing window `label`. */
  onPickWindow: (label: string) => void;
  /** Test-id prefix: `<prefix>-new` and `<prefix>-<label>`. */
  testIdPrefix: string;
  /** The "New window" row's key, when the move has one. */
  newWindowShortcut?: string | null;
}

/**
 * The rows of every "… to window ▸" submenu (#1901, #8698): "New window", then
 * each window by name with its hint (active tab · tab count), the current one
 * disabled and marked "current". The tab menu's "Move to window ▸" and the gear
 * menu's "Move all tabs to window ▸" both render it, so they read alike.
 */
export function WindowPickerItems({
  entries,
  onNewWindow,
  onPickWindow,
  testIdPrefix,
  newWindowShortcut = null,
}: WindowPickerItemsProps) {
  return (
    <>
      <MenuItem
        onSelect={() => onNewWindow()}
        shortcut={newWindowShortcut}
        data-testid={`${testIdPrefix}-new`}
      >
        <Plus size={ICON_SIZE.sm} /> New window
      </MenuItem>
      <MenuSeparator />
      {entries.map((entry) => {
        const hint = entry.isCurrent ? "current" : windowPickerHint(entry);
        return (
          <MenuItem
            key={entry.label}
            disabled={entry.isCurrent}
            onSelect={() => {
              if (!entry.isCurrent) onPickWindow(entry.label);
            }}
            data-testid={`${testIdPrefix}-${entry.label}`}
          >
            <AppWindow size={ICON_SIZE.sm} /> {entry.name}
            {hint && <span className="ui-menu__hint">{hint}</span>}
          </MenuItem>
        );
      })}
    </>
  );
}
