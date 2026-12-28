import { useAppStore, getActiveTab } from "@/store/appStore";
import { eventMatchesSingleBinding } from "@/services/keybindings";
import {
  paneSessionControls,
  type RemoteDesktopToolbarActions,
} from "@/services/paneSessionControls";
import { isEventFromTextInput } from "@/utils/activeContext";
import type { ScaleMode } from "@/types/remoteDesktop";
import type { ContextCommand } from "@/services/contextCommands";

/**
 * The remote desktop toolbar's actions as app commands (#9545): Send
 * Ctrl+Alt+Del, Send Windows key, Clipboard, Files, Scaling, Full screen and
 * Disconnect. They live in the keybinding table (scope `remote-desktop`,
 * category "Remote desktop"), so the command palette lists them while a remote
 * desktop tab is active and Settings ▸ Keyboard can bind them. Each one runs
 * exactly what the toolbar runs: the tab registers its toolbar's handlers in
 * the per-tab controls registry ({@link paneSessionControls}).
 *
 * A bound key works while the canvas holds the keyboard too: the canvas
 * forwards every key to the remote, so {@link handleRemoteDesktopShortcut}
 * matches these keys in the capture phase, before the canvas sees them. Keys
 * the user did not bind (all ship unbound) still go to the remote.
 */

/** The scale modes as commands, in the toolbar's menu order. */
const SCALE_ACTIONS: readonly [string, ScaleMode][] = [
  ["remote-desktop-scale-fit", "fit"],
  ["remote-desktop-scale-pixel", "pixel"],
  ["remote-desktop-scale-match", "match"],
];

/** The actions, in the order the palette, Settings and the docs list them. */
export const REMOTE_DESKTOP_COMMAND_ACTIONS = [
  "remote-desktop-send-ctrl-alt-del",
  "remote-desktop-send-windows-key",
  "remote-desktop-toggle-clipboard",
  "remote-desktop-toggle-files",
  ...SCALE_ACTIONS.map(([action]) => action),
  "remote-desktop-toggle-fullscreen",
  "remote-desktop-disconnect",
] as const;

/** The active tab's id when it is a remote desktop, else `null`. */
function activeRemoteDesktopTabId(): string | null {
  const tab = getActiveTab(useAppStore.getState());
  return tab && tab.contentType === "remote-desktop" ? tab.id : null;
}

/**
 * The toolbar actions of the active remote desktop tab, or `null` when the
 * active tab is none or shows no toolbar (not connected, or another window
 * took the session over).
 */
export function activeRemoteDesktopToolbar(): RemoteDesktopToolbarActions | null {
  const tabId = activeRemoteDesktopTabId();
  if (!tabId) return null;
  return paneSessionControls(tabId)?.toolbar?.() ?? null;
}

/** Disconnect the active remote desktop, as its toolbar's Disconnect does. */
function disconnectActive(): void {
  const tabId = activeRemoteDesktopTabId();
  if (tabId) paneSessionControls(tabId)?.disconnect();
}

const isRemoteDesktopActive = () => activeRemoteDesktopTabId() !== null;
const NOT_CONNECTED = "The remote desktop is not connected";

/** A command that runs a toolbar action while the tab shows its toolbar. */
function toolbarCommand(
  pick: (toolbar: RemoteDesktopToolbarActions) => (() => void) | undefined,
  why: (toolbar: RemoteDesktopToolbarActions) => string | undefined = () => undefined,
  isShown: () => boolean = isRemoteDesktopActive
): ContextCommand {
  return {
    isShown,
    isAvailable: () => {
      const toolbar = activeRemoteDesktopToolbar();
      return !!toolbar && !!pick(toolbar) && why(toolbar) === undefined;
    },
    run: () => {
      const toolbar = activeRemoteDesktopToolbar();
      if (!toolbar || why(toolbar) !== undefined) return;
      pick(toolbar)?.();
    },
    get unavailableReason() {
      const toolbar = activeRemoteDesktopToolbar();
      return toolbar ? why(toolbar) : NOT_CONNECTED;
    },
  };
}

/** The commands, keyed by action id; spread into {@link CONTEXT_COMMANDS}. */
export const REMOTE_DESKTOP_COMMANDS: Record<string, ContextCommand> = {
  "remote-desktop-send-ctrl-alt-del": toolbarCommand(
    (t) => t.sendCtrlAltDel,
    (t) => (t.sendCtrlAltDel ? undefined : "The session is view-only")
  ),
  // Offered only where the toolbar offers it: ⌘ sends Ctrl on macOS (#6930).
  "remote-desktop-send-windows-key": toolbarCommand(
    (t) => t.sendWindowsKey,
    undefined,
    () => !!activeRemoteDesktopToolbar()?.sendWindowsKey
  ),
  "remote-desktop-toggle-clipboard": toolbarCommand((t) => t.toggleClipboard),
  // Hidden where the toolbar hides Files (view-only, a type without transfer).
  "remote-desktop-toggle-files": toolbarCommand(
    (t) => t.toggleFiles,
    (t) => t.filesUnavailableReason ?? undefined,
    () => isRemoteDesktopActive() && !!activeRemoteDesktopToolbar()?.toggleFiles
  ),
  ...Object.fromEntries(
    SCALE_ACTIONS.map(([action, mode]): [string, ContextCommand] => [
      action,
      toolbarCommand(
        (t) => () => t.setScaleMode(mode),
        (t) =>
          t.scaleModes.includes(mode)
            ? t.scaleOffReasons?.[mode]
            : "The session has a fixed resolution"
      ),
    ])
  ),
  "remote-desktop-toggle-fullscreen": toolbarCommand((t) => t.toggleFullscreen),
  // The toolbar's Disconnect, through the same entry the tab menus use (#9542).
  "remote-desktop-disconnect": toolbarCommand(() => disconnectActive),
};

/** The key code whose key-down {@link handleRemoteDesktopShortcut} consumed. */
let consumedCode: string | null = null;

/**
 * Run the remote desktop action bound to `event`'s key while a remote desktop
 * tab is active and its toolbar's actions can run. Called in the capture
 * phase, before the canvas forwards the key to the remote, so a bound key
 * works while the canvas holds the keyboard. A key typed into a text field
 * (the clipboard draft) stays there. Returns whether an action ran (the event
 * is then consumed, and so is its key-up, which the remote never pressed).
 */
export function handleRemoteDesktopShortcut(event: KeyboardEvent): boolean {
  if (event.type === "keyup") {
    if (consumedCode === null || event.code !== consumedCode) return false;
    consumedCode = null;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  if (isEventFromTextInput(event)) return false;
  const action = REMOTE_DESKTOP_COMMAND_ACTIONS.find((a) => eventMatchesSingleBinding(event, a));
  if (!action) return false;
  const command = REMOTE_DESKTOP_COMMANDS[action];
  if (!command.isAvailable()) return false;
  event.preventDefault();
  event.stopPropagation();
  consumedCode = event.code;
  command.run();
  return true;
}
