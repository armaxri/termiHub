/**
 * The session actions of each mounted remote-desktop tab, by tab id (#9542).
 *
 * A remote desktop's session lives in its pane (`useRemoteDesktopSession`),
 * not in the store, so the tab-strip and maximized-title menus reach its
 * Disconnect and Reconnect through here. The pane registers what its toolbar's
 * Disconnect and its overlay's Reconnect run; the menus run exactly that.
 */

import type { ScaleMode } from "@/types/remoteDesktop";

/** What a remote-desktop tab's menus can do to its session. */
export interface RemoteDesktopSessionControls {
  /** End the session, keeping the tab; cancels a connect or a reconnect. */
  disconnect: () => void;
  /** Connect afresh after the session ended or failed. */
  reconnect: () => void;
  /**
   * The toolbar's actions while the pane shows its toolbar, else `null`; the
   * command palette and bound keys run them (#9545).
   */
  toolbar?: () => RemoteDesktopToolbarActions | null;
}

/**
 * What the remote desktop toolbar runs (#9545). An action the toolbar does not
 * offer right now is absent: Send Ctrl+Alt+Del on a view-only session, Send
 * Windows key unless ⌘ sends Ctrl, Files where the toolbar hides it.
 */
export interface RemoteDesktopToolbarActions {
  sendCtrlAltDel?: () => void;
  sendWindowsKey?: () => void;
  toggleClipboard: () => void;
  toggleFiles?: () => void;
  /** Why Files is off (the toolbar button's tooltip), or `null` when it runs. */
  filesUnavailableReason: string | null;
  /** The scale modes the session offers. */
  scaleModes: readonly ScaleMode[];
  setScaleMode: (mode: ScaleMode) => void;
  toggleFullscreen: () => void;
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
