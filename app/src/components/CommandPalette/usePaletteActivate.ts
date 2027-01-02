import { useCallback, type ReactNode } from "react";
import { useAppStore } from "@/store/appStore";
import { showTabPlace } from "@/utils/showTabInWindow";
import { openRunPicker } from "@/services/contextCommands";
import { useConnectSavedConnection } from "@/hooks/useConnectSavedConnection";
import { useGuardedConnect } from "@/hooks/useGuardedConnect";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { openAgentConnection, type ConnectAgent } from "@/utils/openAgentConnection";
import { browseFilesOf, openTabOfConnection } from "@/utils/connectionFileActions";
import {
  toggleAgentDefinitionFavorite,
  toggleConnectionFavorite,
} from "@/utils/connectionFavorites";
import type { SavedConnection } from "@/types/connection";
import { rememberPaletteEntry } from "./paletteRecents";
import { runAgentRowEntry } from "./paletteAgentEntries";
import { isGoneTarget } from "./paletteRanking";
import {
  isDisabled,
  opensMoreActions,
  wayOnOf,
  type PaletteEntry,
  type PaletteMode,
} from "./paletteEntry";
import type { ServiceActionsOf } from "./paletteServiceEntries";
import type { PaletteActivate } from "./PaletteOption";

/** What {@link usePaletteActivate} needs of the palette. */
interface PaletteActivateOptions {
  mode: PaletteMode;
  /** The mode's entries, to prune recents whose target is gone. */
  entries: readonly PaletteEntry[];
  /** Where an automation would type, or null without a terminal tab. */
  runTarget: string | null;
  setMode: (mode: PaletteMode) => void;
  setQuery: (query: string) => void;
  /** List a service's other actions (#10108): Alt+Enter on its row. */
  openServiceActions?: (of: ServiceActionsOf) => void;
}

type AppState = ReturnType<typeof useAppStore.getState>;

/** What runs an entry once the palette has closed. */
interface PaletteRunners {
  mode: PaletteMode;
  runTarget: string | null;
  runAutomation: AppState["runAutomation"];
  getBroadcastTargetTabIds: AppState["getBroadcastTargetTabIds"];
  requestLaunchWorkspace: AppState["requestLaunchWorkspace"];
  launchWorkspaceInNewWindow: AppState["launchWorkspaceInNewWindow"];
  openSettingsTab: AppState["openSettingsTab"];
  connect: (connection: SavedConnection) => unknown;
  guardedConnect: ReturnType<typeof useGuardedConnect>["connect"];
  connectAgent: ConnectAgent;
}

/** Run an entry that is not a sub-picker, the palette already closed. */
function runPaletteEntry(
  entry: Exclude<PaletteEntry, { kind: "broadcast" }>,
  newSession: boolean,
  run: PaletteRunners
): void {
  if (entry.kind === "command") {
    entry.run();
  } else if (entry.kind === "tab") {
    // Its group, panel and tab come to the front, and a terminal takes focus;
    // a tab of another window brings that window to the front (#8683).
    showTabPlace(entry.place);
  } else if (entry.kind === "automation") {
    // Without a terminal there is nothing to type into: ask where.
    if (run.runTarget === null) openRunPicker(entry.automationId);
    else void run.runAutomation(entry.automationId, { origin: "palette" });
  } else if (entry.kind === "broadcast-pick") {
    // Resolve the group at run time so it reflects the latest connections.
    void run.runAutomation(entry.automationId, {
      targetTabIds: run.getBroadcastTargetTabIds(),
      origin: "palette",
    });
  } else if (entry.kind === "workspace") {
    // Alt+Enter opens it in a new window, keeping the open tabs (#9152);
    // otherwise the shared entry point confirms first when sessions would end.
    if (newSession) void run.launchWorkspaceInNewWindow(entry.workspaceId);
    else run.requestLaunchWorkspace(entry.workspaceId);
  } else if (entry.kind === "setting") {
    // On the setting itself: scrolled to, its control focused, briefly
    // highlighted (#8736), not at the top of its page.
    run.openSettingsTab({ category: entry.category, section: entry.anchor });
  } else if (entry.kind === "agent") {
    runAgentRowEntry(entry);
  } else if (entry.kind === "agent-connection" && entry.openTab && !newSession) {
    // Already open: go there, as a saved connection does (#9224).
    showTabPlace(entry.openTab);
  } else if (entry.kind === "agent-connection") {
    // On its agent, connecting the agent first, as its favorite does (#8516).
    void openAgentConnection(
      {
        agent: { id: entry.agentId, name: entry.agentName },
        definitionId: entry.definitionId,
        details: entry.details,
      },
      run.connectAgent
    );
  } else if (entry.kind === "agent-favorite") {
    toggleAgentDefinitionFavorite(entry.agentId, entry.definitionId);
  } else if (run.mode === "favorite") {
    void toggleConnectionFavorite(entry.connection.id);
  } else if (run.mode === "browse-files") {
    const conn = entry.connection;
    browseFilesOf(openTabOfConnection(conn.id), (then) => void run.guardedConnect(conn, then));
  } else if (entry.openTab && !newSession) {
    // Already open, here or in another window (#8683): go there rather than
    // opening a second session (#7930).
    showTabPlace(entry.openTab);
  } else {
    void run.connect(entry.connection);
  }
}

/**
 * What Enter (or a click) on an entry does: remember it, enter its sub-picker,
 * or close the palette and run it. Also returns the plain-FTP warning
 * "Browse files on…" may show (#7099).
 */
export function usePaletteActivate({
  mode,
  entries,
  runTarget,
  setMode,
  setQuery,
  openServiceActions,
}: PaletteActivateOptions): { activate: PaletteActivate; insecureFtpDialog: ReactNode } {
  const setOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const runAutomation = useAppStore((s) => s.runAutomation);
  const requestLaunchWorkspace = useAppStore((s) => s.requestLaunchWorkspace);
  const launchWorkspaceInNewWindow = useAppStore((s) => s.launchWorkspaceInNewWindow);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const getBroadcastTargetTabIds = useAppStore((s) => s.getBroadcastTargetTabIds);
  const { connect } = useConnectSavedConnection();
  const connectAgent = useConnectAgent();
  // "Browse files on…" connects like the sidebar: plain FTP asks first (#7099).
  const { connect: guardedConnect, dialog: insecureFtpDialog } = useGuardedConnect();

  const activate = useCallback<PaletteActivate>(
    (entry, { newSession = false } = {}) => {
      if (!entry) return;
      // A context-bound command with no applicable target is inert: leave the
      // palette open so the user sees it did nothing (and why, via the disabled
      // affordance) rather than silently dismissing. One with a known fix
      // goes there instead (#10258).
      if (isDisabled(entry)) {
        const wayOn = wayOnOf(entry);
        if (!wayOn) return;
        setOpen(false);
        wayOn.run();
        return;
      }
      // Alt+Enter on a service's row lists its other actions (#10108), as on
      // a connection's it opens another session: the palette stays open.
      if (newSession && mode === "root" && opensMoreActions(entry) && openServiceActions) {
        openServiceActions({ subject: entry.subject ?? "", except: entry.key });
        return;
      }
      // A sub-picker's pick is not a root entry, so it is not remembered.
      // Nor is an open tab: its key ends with the tab.
      if (mode === "root" && entry.kind !== "tab") {
        const liveKeys = new Set(entries.map((e) => e.key));
        rememberPaletteEntry(entry.key, (key) => isGoneTarget(key, liveKeys));
      }
      // Entering a sub-picker keeps the palette open with a fresh query.
      if (entry.kind === "broadcast" || (entry.kind === "command" && entry.picker)) {
        setMode(entry.kind === "broadcast" ? "broadcast" : (entry.picker ?? "root"));
        setQuery("");
        return;
      }
      // Close first so the palette never stacks over a follow-on dialog (e.g.
      // the password prompt a connect may trigger).
      setOpen(false);
      runPaletteEntry(entry, newSession, {
        mode,
        runTarget,
        runAutomation,
        getBroadcastTargetTabIds,
        requestLaunchWorkspace,
        launchWorkspaceInNewWindow,
        openSettingsTab,
        connect,
        guardedConnect,
        connectAgent,
      });
    },
    [
      connect,
      guardedConnect,
      connectAgent,
      mode,
      entries,
      runAutomation,
      runTarget,
      requestLaunchWorkspace,
      launchWorkspaceInNewWindow,
      openSettingsTab,
      getBroadcastTargetTabIds,
      setOpen,
      setMode,
      setQuery,
      openServiceActions,
    ]
  );
  return { activate, insecureFtpDialog };
}
