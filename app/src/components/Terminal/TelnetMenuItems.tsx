import { MessageCircleQuestion } from "lucide-react";
import { MenuItem, MenuSeparator } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { getActionAccelerator } from "@/services/keybindings";
import { actionLabel } from "@/services/actionLabel";
import { runTelnetCommand, type BreakTab } from "@/services/sendBreak";
import { SendBreakMenuItem } from "./SendBreakMenuItem";

/** Props for {@link TelnetMenuItems}. */
export interface TelnetMenuItemsProps {
  /** The telnet tab and its session. */
  tab: BreakTab;
  /** Prefix of each row's `data-testid`. */
  testIdPrefix: string;
}

/**
 * The telnet section of a terminal menu: Send break (#9546), in the place and
 * with the row the serial section opens with, so one binding serves both; then
 * Are you there (`IAC AYT`, #9570), whose answer the server prints in the
 * terminal.
 */
export function TelnetMenuItems({ tab, testIdPrefix }: TelnetMenuItemsProps) {
  return (
    <>
      <MenuSeparator />
      <SendBreakMenuItem target={{ protocol: "telnet", tab }} testIdPrefix={testIdPrefix} />
      <MenuItem
        icon={<MessageCircleQuestion size={ICON_SIZE.sm} />}
        shortcut={getActionAccelerator("telnet-are-you-there")}
        onSelect={() => void runTelnetCommand(tab, "areYouThere")}
        data-testid={`${testIdPrefix}-telnet-are-you-there`}
      >
        {actionLabel("telnet-are-you-there")}
      </MenuItem>
    </>
  );
}
