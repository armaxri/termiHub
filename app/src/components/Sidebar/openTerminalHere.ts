/**
 * "Open a terminal here" in the file browser (#8847): a new terminal that
 * starts in the folder being looked at.
 *
 * - **Local browsing**: New terminal (`addLocalShellTab`) with the folder as
 *   its starting directory. The default shell is the one Settings ▸ Default
 *   shell names; a WSL default reads the folder in its `/mnt/` form. Always
 *   available for a local folder.
 * - **SSH browsing**: a new session of the saved SSH connection the browsed
 *   tab came from, which `cd`s into the folder once it is up (SSH cannot set a
 *   start folder at spawn, #1511).
 *
 * Every other browser (SFTP-only, FTP, an agent, a container, an SSH tab with
 * no saved connection) has no shell that can start there, so the action is
 * not offered.
 */
import { useMemo } from "react";

import { useAppStore } from "@/store/appStore";
import { getActiveTab } from "@/store/layoutHelpers";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import type { FileBrowserMode } from "@/store/fileBrowsersBridge";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedFileBrowsers } from "@/store/useProjectedFileBrowsers";
import type { SavedConnection } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";
import { connectSavedConnection } from "@/utils/connectSavedConnection";
import { quotePath } from "@/utils/quotePath";
import { findSavedConnection } from "@/utils/workspaceTabKinds";

/** The name of the action, in the header menu and in a folder's menus. */
export const OPEN_TERMINAL_HERE_LABEL = "Open a terminal here";

/** Where "Open a terminal here" opens its terminal. */
export type OpenTerminalHereTarget =
  | { kind: "local" }
  | { kind: "ssh"; connection: SavedConnection };

/**
 * Where "Open a terminal here" opens for a browser in `mode` showing the
 * files of `ownerTab`, or `null` when no shell can start in its folders.
 */
export function openTerminalHereTarget(
  mode: FileBrowserMode,
  ownerTab: TerminalTab | null,
  savedConnections: SavedConnection[]
): OpenTerminalHereTarget | null {
  if (mode === "local") return { kind: "local" };
  if (mode !== "session" || !ownerTab || ownerTab.connectionType !== "ssh") return null;
  const connection = findSavedConnection(ownerTab, savedConnections);
  return connection?.config.type === "ssh" ? { kind: "ssh", connection } : null;
}

/** Open a terminal at `path` for `target`. */
export function openTerminalHere(target: OpenTerminalHereTarget, path: string): void {
  if (target.kind === "local") {
    useAppStore.getState().addLocalShellTab({ startingDirectory: path });
    return;
  }
  void connectSavedConnection(target.connection, { initialCommand: `cd ${quotePath(path)}` });
}

/**
 * The tab whose files the session browser shows: the active tab when it owns
 * `sessionId`, else any tab of that session.
 */
function sessionOwnerTab(
  activeTab: TerminalTab | null,
  sessionId: string | null
): TerminalTab | null {
  if (!sessionId) return null;
  if (activeTab?.sessionId === sessionId) return activeTab;
  return (
    getAllTabsAcrossGroupTrees().find((t) => t.sessionId === sessionId && !t.editorMeta) ?? null
  );
}

/**
 * Whose files a folder menu shows, for "Open a terminal here" (#9610): this
 * computer, or the files of a session. The transfer view's panes name their
 * own side; the sidebar browser leaves it out and its own state is used.
 */
export interface OpenTerminalHereSource {
  mode: FileBrowserMode;
  /** The session whose files are shown (`session` mode). */
  sessionId: string | null;
}

/**
 * "Open a terminal here" for `source`, by default the sidebar file browser as
 * it is now: a function that opens a terminal at a folder's path, or `null`
 * when the browsed files have no shell to start in.
 */
export function useOpenTerminalHere(
  source?: OpenTerminalHereSource
): ((path: string) => void) | null {
  const { mode: sidebarMode } = useProjectedFileBrowsers();
  const sidebarSessionId = useAppStore((s) => s.sessionFileBrowserId);
  const activeTab = useAppStore((s) => getActiveTab(s));
  const { connections } = useProjectedConnections();
  const mode = source ? source.mode : sidebarMode;
  const sessionId = source ? source.sessionId : sidebarSessionId;
  return useMemo(() => {
    const owner = mode === "session" ? sessionOwnerTab(activeTab, sessionId) : null;
    const target = openTerminalHereTarget(mode, owner, connections);
    return target ? (path: string) => openTerminalHere(target, path) : null;
  }, [mode, sessionId, activeTab, connections]);
}
