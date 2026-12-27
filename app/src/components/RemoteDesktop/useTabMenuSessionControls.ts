import { useEffect, useRef } from "react";
import type { RemoteDesktopSession } from "@/hooks/useRemoteDesktopSession";
import {
  registerRemoteDesktopControls,
  type RemoteDesktopToolbarActions,
} from "@/services/remoteDesktopSessionControls";

/** The session fields the tab menus' actions run. */
type MenuSession = Pick<
  RemoteDesktopSession,
  "state" | "disconnect" | "cancelConnect" | "cancelReconnect" | "reconnect"
>;

/**
 * Give the tab-strip and maximized-title menus this pane's Disconnect and
 * Reconnect (#9542), for as long as the pane is mounted. Disconnect runs what
 * the pane itself offers in the session's state: the connect overlay's Cancel
 * while it dials or signs in, the reconnect overlay's Cancel while the
 * auto-reconnect runs, else the toolbar's Disconnect. Reconnect runs the
 * overlay's Reconnect. Neither drives a session another window took over.
 * `toolbar` is what the shown toolbar runs, for the palette and bound keys
 * (#9545); `null` while the pane shows no toolbar.
 */
export function useTabMenuSessionControls(
  tabId: string,
  session: MenuSession,
  evicted: boolean,
  toolbar: RemoteDesktopToolbarActions | null = null
): void {
  const latest = useRef({ session, evicted, toolbar });
  latest.current = { session, evicted, toolbar };
  useEffect(
    () =>
      registerRemoteDesktopControls(tabId, {
        disconnect: () => {
          const { session: s, evicted: away } = latest.current;
          if (away) return;
          if (s.state === "connecting" || s.state === "authenticating") s.cancelConnect();
          else if (s.state === "reconnecting") s.cancelReconnect();
          else s.disconnect();
        },
        reconnect: () => {
          const { session: s, evicted: away } = latest.current;
          if (!away) s.reconnect();
        },
        toolbar: () => (latest.current.evicted ? null : latest.current.toolbar),
      }),
    [tabId]
  );
}
