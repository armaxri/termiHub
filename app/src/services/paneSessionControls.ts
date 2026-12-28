/**
 * The session actions of each mounted pane that owns its session, by tab id:
 * a remote desktop (#9542) and a terminal-less file browser (#9550).
 *
 * Such a pane keeps its session in the pane itself (`useRemoteDesktopSession`,
 * `FileBrowserTab`), not in the store, so the tab-strip and maximized-title
 * menus reach its Disconnect and Reconnect through here. The pane registers
 * what its own Disconnect and Reconnect run; the menus run exactly that.
 */

import type { ScaleMode } from "@/types/remoteDesktop";

/** What a pane-owned session's tab menus can do to it. */
export interface PaneSessionControls {
  /** End the session, keeping the tab; cancels a connect or a reconnect. */
  disconnect: () => void;
  /** Connect afresh after the session ended or failed. */
  reconnect: () => void;
  /**
   * A remote desktop's toolbar actions while the pane shows its toolbar, else
   * `null`; the command palette and bound keys run them (#9545).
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
  /**
   * Offered scale modes that are off, with the reason the toolbar's scaling
   * menu gives (#9768): Match window after the server refused to resize.
   */
  scaleOffReasons?: Partial<Record<ScaleMode, string>>;
  setScaleMode: (mode: ScaleMode) => void;
  toggleFullscreen: () => void;
}

const controls = new Map<string, PaneSessionControls>();

/**
 * Register `tabId`'s session actions while its pane is mounted. Returns the
 * unregister call, which only removes these controls (a remount that already
 * registered new ones keeps them).
 */
export function registerPaneSessionControls(tabId: string, entry: PaneSessionControls): () => void {
  controls.set(tabId, entry);
  return () => {
    if (controls.get(tabId) === entry) controls.delete(tabId);
  };
}

/** The session actions of `tabId`'s pane, or `undefined` when no such pane is mounted. */
export function paneSessionControls(tabId: string): PaneSessionControls | undefined {
  return controls.get(tabId);
}
