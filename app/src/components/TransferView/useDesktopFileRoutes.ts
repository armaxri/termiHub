import { useEffect, useMemo, useState } from "react";
import { openRemoteDesktopBrowser } from "@/components/RemoteDesktop/browseRemoteFiles";
import {
  remoteDesktopFileRoute,
  useRemoteDesktopFileRouteStore,
} from "@/store/remoteDesktopFileRouteStore";
import type { TabContent } from "@/types/terminal";
import type { TransferDesktopRoute, TransferRemoteOption } from "@/utils/transferViewRemotes";

/**
 * The ready file routes of the open remote desktops (#9290), by tab id: the
 * remote desktops the transfer view's remote pane can pair with. Read from the
 * routes the desktop tabs publish (the answer their Files popover and the File
 * browser sidebar use, #9288), so nothing is resolved twice. A route that is
 * resolving, degraded, unavailable or failed is left out, as is one published
 * for a session the tab no longer holds.
 */
export function useDesktopFileRoutes(
  tabs: readonly TabContent[]
): Readonly<Record<string, TransferDesktopRoute>> {
  const published = useRemoteDesktopFileRouteStore((s) => s.routes);
  return useMemo(() => {
    const ready: Record<string, TransferDesktopRoute> = {};
    for (const tab of tabs) {
      if (tab.contentType !== "remote-desktop" || !tab.sessionId) continue;
      const route = remoteDesktopFileRoute(published, tab.id);
      if (route?.sessionId !== tab.sessionId || route.files.status !== "ready") continue;
      ready[tab.id] = { channel: route.files.channel, defaultDir: route.files.defaultDir };
    }
    return ready;
  }, [tabs, published]);
}

/**
 * The session the remote pane lists for `remote` (#9290). A session tab's own
 * session lists at once; a remote desktop's graphical session lists through
 * its file side channel, which is opened here first — the same registration
 * **Browse remote files** makes, without showing the sidebar. `null` until it
 * is open, or when it could not be opened (the failure is toasted).
 */
export function useRemotePaneSession(remote: TransferRemoteOption | null): string | null {
  const desktop = remote?.kind === "remote-desktop" ? remote : null;
  const desktopKey = desktop ? `${desktop.tabId}=${desktop.sessionId}` : null;
  const [opened, setOpened] = useState<string | null>(null);

  useEffect(() => {
    setOpened(null);
    if (!desktopKey) return;
    const [tabId, sessionId] = desktopKey.split("=");
    let stale = false;
    void openRemoteDesktopBrowser(tabId, sessionId, undefined, false).then((ok) => {
      if (!stale && ok) setOpened(desktopKey);
    });
    return () => {
      stale = true;
    };
  }, [desktopKey]);

  return useMemo(() => {
    if (!remote) return null;
    if (remote.kind !== "remote-desktop") return remote.sessionId;
    return opened === desktopKey ? remote.sessionId : null;
  }, [remote, opened, desktopKey]);
}
