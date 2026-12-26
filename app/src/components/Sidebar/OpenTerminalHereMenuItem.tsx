import { MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { commandIcon } from "@/services/commandIcons";
import { OPEN_TERMINAL_HERE_LABEL, useOpenTerminalHere } from "./openTerminalHere";

/** Props of {@link OpenTerminalHereMenuItem}. */
export interface OpenTerminalHereMenuItemProps {
  /** The folder the terminal starts in. */
  path: string;
  /**
   * Why it is off, e.g. for a folder whose name is not valid UTF-8 text
   * (#7735); `null` while it is on. Off, it stays reachable and says why
   * (#9023).
   */
  disabledReason?: string | null;
  /** Test id prefix of the menu (`<prefix>-open-terminal-here`). */
  testIdPrefix: string;
}

/**
 * "Open a terminal here" in a folder's menus (#8847): the row's kebab and
 * right-click menus render this one item, with the New terminal glyph. Not
 * rendered where the browsed files have no shell that can start in a folder.
 */
export function OpenTerminalHereMenuItem({
  path,
  disabledReason = null,
  testIdPrefix,
}: OpenTerminalHereMenuItemProps) {
  const openHere = useOpenTerminalHere();
  if (!openHere) return null;
  const Icon = commandIcon("new-terminal");
  return (
    <MenuItem
      disabledReason={disabledReason}
      onSelect={() => openHere(path)}
      data-testid={`${testIdPrefix}-open-terminal-here`}
    >
      <Icon size={ICON_SIZE.sm} /> {OPEN_TERMINAL_HERE_LABEL}
    </MenuItem>
  );
}
