import { MenuSeparator } from "@/components/ui";
import type { BreakTab } from "@/services/sendBreak";
import { SendBreakMenuItem } from "./SendBreakMenuItem";

/** Props for {@link TelnetMenuItems}. */
export interface TelnetMenuItemsProps {
  /** The telnet tab and its session. */
  tab: BreakTab;
  /** Prefix of each row's `data-testid`. */
  testIdPrefix: string;
}

/**
 * The telnet section of a terminal menu (#9546): Send break, in the place and
 * with the row the serial section opens with, so one binding serves both.
 */
export function TelnetMenuItems({ tab, testIdPrefix }: TelnetMenuItemsProps) {
  return (
    <>
      <MenuSeparator />
      <SendBreakMenuItem target={{ protocol: "telnet", tab }} testIdPrefix={testIdPrefix} />
    </>
  );
}
