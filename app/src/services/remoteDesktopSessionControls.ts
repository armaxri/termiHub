/**
 * The session actions of each mounted remote-desktop tab, by tab id (#9542).
 *
 * A remote desktop's session lives in its pane (`useRemoteDesktopSession`),
 * not in the store, so the tab-strip and maximized-title menus reach its
 * Disconnect and Reconnect through here. The pane registers what its toolbar's
 * Disconnect and its overlay's Reconnect run; the menus run exactly that.
 */

/** What a remote-desktop tab's menus can do to its session. */
export interface RemoteDesktopSessionControls {
  /** End the session, keeping the tab; cancels a connect or a reconnect. */
  disconnect: () => void;
  /** Connect afresh after the session ended or failed. */
  reconnect: () => void;
}

const controls = new Map<string, RemoteDesktopSessionControls>();

/**
 * Register `tabId`'s session actions while its pane is mounted. Returns the
 * unregister call, which only removes these controls (a remount that already
 * registered new ones keeps them).
 */
export function registerRemoteDesktopControls(
  tabId: string,
  entry: RemoteDesktopSessionControls
): () => void {
  controls.set(tabId, entry);
  return () => {
    if (controls.get(tabId) === entry) controls.delete(tabId);
  };
}

/** The session actions of `tabId`'s remote desktop, or `undefined` when it is none. */
export function remoteDesktopControls(tabId: string): RemoteDesktopSessionControls | undefined {
  return controls.get(tabId);
}
