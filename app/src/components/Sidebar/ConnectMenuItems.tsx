import { useCallback } from "react";
import { SplitSquareHorizontal } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import { t, tf } from "@/i18n/catalog";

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
  /**
   * The size of the multi-selection the entries act on (#8464), 0 or absent
   * for one row. With a selection they read "Connect N" and "Connect N in new
   * panel", as every other bulk entry names its count.
   */
  count?: number;
}

/**
 * The connect entries of a row menu (#8201): "Connect", then "Connect in new
 * panel". Every row you connect to shows them from here, in this order and
 * with these words: a saved connection, a favorite, an agent's connection and
 * a recent session. On a multi-selection they name the count (#8464).
 */
export function ConnectMenuItems({
  onConnect,
  onConnectInNewPanel,
  shortcut,
  connectTestId,
  newPanelTestId,
  count = 0,
}: ConnectMenuItemsProps) {
  const bulk = count > 1;
  return (
    <>
      <MenuItem
        icon={<MEANING_ICONS.connect size={ICON_SIZE.sm} />}
        shortcut={shortcut}
        onSelect={onConnect}
        data-testid={connectTestId}
      >
        {bulk ? tf("connect.menu.connectMany", { count }) : t("connect.menu.connect")}
      </MenuItem>
      <MenuItem
        icon={<SplitSquareHorizontal size={ICON_SIZE.sm} />}
        onSelect={onConnectInNewPanel}
        data-testid={newPanelTestId}
      >
        {bulk ? tf("connect.menu.newPanelMany", { count }) : t("connect.menu.newPanel")}
      </MenuItem>
    </>
  );
}

/**
 * Runs a connect in a new panel (#8201): it splits the active panel first, and
 * the new panel becomes the active one, so the connect opens its tab there.
 * A connect of several (#8464) splits once: every tab opens in the one new
 * panel, as "Reopen all" puts every reopened tab in the active panel.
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
