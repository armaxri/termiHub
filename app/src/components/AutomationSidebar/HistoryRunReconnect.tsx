import { Button, MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  SESSION_ACTION_ICONS,
  sessionMenuActionLabel,
} from "@/components/Terminal/terminalTabMenuItems";
import { runTerminalSessionAction, useRunTerminalSessionAction } from "./useHistoryRunWays";

/** Props of {@link HistoryRunReconnectButton} and {@link HistoryRunReconnectMenuItem}. */
export interface HistoryRunReconnectProps {
  /** The run whose terminal's link dropped. */
  runId: string;
  /** Its terminal, still open. */
  tabId: string;
}

/**
 * The button of a run whose terminal's link dropped (#9303): the terminal's
 * own session action (Reconnect, or Restart for a local process), so the
 * "What to do" that says to connect it again has a button. Nothing while the
 * terminal is live or already reconnecting.
 */
export function HistoryRunReconnectButton({ runId, tabId }: HistoryRunReconnectProps) {
  const action = useRunTerminalSessionAction(tabId);
  if (action === null) return null;
  const Icon = SESSION_ACTION_ICONS[action];
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={<Icon size={ICON_SIZE.xs} />}
      onClick={() => runTerminalSessionAction(tabId, action)}
      data-testid={`automation-run-reconnect-${runId}`}
    >
      {sessionMenuActionLabel(action)}
    </Button>
  );
}

/** The row-menu item of {@link HistoryRunReconnectButton}. */
export function HistoryRunReconnectMenuItem({ runId, tabId }: HistoryRunReconnectProps) {
  const action = useRunTerminalSessionAction(tabId);
  if (action === null) return null;
  const Icon = SESSION_ACTION_ICONS[action];
  return (
    <MenuItem
      icon={<Icon size={ICON_SIZE.sm} />}
      onSelect={() => runTerminalSessionAction(tabId, action)}
      data-testid={`automation-run-menu-reconnect-${runId}`}
    >
      {sessionMenuActionLabel(action)}
    </MenuItem>
  );
}
