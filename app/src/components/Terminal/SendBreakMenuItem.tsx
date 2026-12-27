import { OctagonPause } from "lucide-react";
import { MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { getActionAccelerator } from "@/services/keybindings";
import { actionLabel } from "@/services/actionLabel";
import { runSendBreak, type BreakTarget } from "@/services/sendBreak";

/** Props for {@link SendBreakMenuItem}. */
export interface SendBreakMenuItemProps {
  /** The tab to send the break on, and whether it is serial or telnet. */
  target: BreakTarget;
  /** Prefix of the row's `data-testid`. */
  testIdPrefix: string;
}

/**
 * The "Send break" row of a terminal menu (#6753, #9546): one row, icon,
 * label and binding (`serial-send-break`) for a serial line's BREAK and a
 * telnet `IAC BRK`.
 */
export function SendBreakMenuItem({ target, testIdPrefix }: SendBreakMenuItemProps) {
  return (
    <MenuItem
      icon={<OctagonPause size={ICON_SIZE.sm} />}
      shortcut={getActionAccelerator("serial-send-break")}
      onSelect={() => void runSendBreak(target)}
      data-testid={`${testIdPrefix}-${target.protocol}-break`}
    >
      {actionLabel("serial-send-break")}
    </MenuItem>
  );
}
