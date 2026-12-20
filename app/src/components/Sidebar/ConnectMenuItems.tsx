import { useCallback } from "react";
import { SplitSquareHorizontal } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";

/** Props of {@link ConnectMenuItems}. */
export interface ConnectMenuItemsProps {
  onConnect: () => void;
  onConnectInNewPanel: () => void;
  /** The key hint of Connect: the list's activate key. */
  shortcut?: string;
  /** Test id of Connect. */
  connectTestId: string;
  /** Test id of "Connect in new panel". */
  newPanelTestId: string;
}

/**
 * The connect entries of a row menu (#8201): "Connect", then "Connect in new
 * panel". Every row you connect to shows them from here, in this order and
 * with these words: a saved connection, a favorite, an agent's connection and
 * a recent session.
 */
export function ConnectMenuItems({
  onConnect,
  onConnectInNewPanel,
  shortcut,
  connectTestId,
  newPanelTestId,
}: ConnectMenuItemsProps) {
  return (
    <>
      <MenuItem
        icon={<MEANING_ICONS.connect size={ICON_SIZE.sm} />}
        shortcut={shortcut}
        onSelect={onConnect}
        data-testid={connectTestId}
      >
        Connect
      </MenuItem>
      <MenuItem
        icon={<SplitSquareHorizontal size={ICON_SIZE.sm} />}
        onSelect={onConnectInNewPanel}
        data-testid={newPanelTestId}
      >
        Connect in new panel
      </MenuItem>
    </>
  );
}

/**
 * Runs a connect in a new panel (#8201): it splits the active panel first, and
 * the new panel becomes the active one, so the connect opens its tab there.
 */
export function useConnectInNewPanel(): (connect: () => void) => void {
  const splitPanel = useAppStore((s) => s.splitPanel);
  return useCallback(
    (connect: () => void) => {
      splitPanel();
      connect();
    },
    [splitPanel]
  );
}
