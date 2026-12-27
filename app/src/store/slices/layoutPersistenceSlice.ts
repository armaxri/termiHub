import { cancelDebouncedWrite, debounceWrite } from "@/utils/debouncedWrites";
import { unconfirmedConnectionCheck } from "@/services/savedConnectionTrust";
import { StateCreator } from "zustand";

import type { AppState } from "../appStore";
import {
  beginRestoreGuard,
  collectRestoreCohort,
  LAST_SESSION_SAVE_DEBOUNCE_MS,
  probeRestorePromptReachability,
  teardownAllSessions,
} from "../restoreHelpers";
import { captureAllWindows, currentWindowLabel, restoreWindowedLayout } from "../windowHelpers";
import { openWindow } from "@/services/api";
import { showOpenTabs } from "@/services/showOpenTabs";
import { getComposedLayout, tabContentFromGroups } from "../layoutHelpers";
import {
  stampWindowId,
  buildWindowsMeta,
  planWindowRestore,
  hasWindowDimension,
} from "@/utils/windowPersistence";
import type { WorkspaceTabGroupDef, WorkspaceWindowDef } from "@/types/workspace";
import {
  loadWorkspace as apiLoadWorkspace,
  saveWorkspace as apiSaveWorkspace,
} from "@/services/workspaceApi";
import {
  buildTabGroupsFromWorkspace,
  captureAllTabGroups,
  countWorkspaceTabs,
  getWorkspaceLeaves,
} from "@/utils/workspaceLayout";
import {
  filterSessionBySelection,
  resolveRestoreMode,
  summarizeLastSession,
  type RestorePrompt,
} from "@/utils/restoreMode";
import { newId } from "@/services/transport/ids";
import { resolveImportTrust } from "@/services/workspaceImportTrust";
import {
  saveLastSession as apiSaveLastSession,
  loadLastSession as apiLoadLastSession,
  clearLastSession as apiClearLastSession,
} from "@/services/lastSessionApi";
import { resolveConnectionCredential } from "@/utils/resolveConnectionCredential";
import {
  activateWorkspace,
  getActiveWorkspace,
  loadExistingWorkspaceSettings,
} from "@/services/workspaceSettings";
import { frontendLog } from "@/utils/frontendLog";
import { readConfigBoolean, readConfigString } from "@/utils/connectionConfigFields";
import { toast } from "@/components/ui";
import { getAllLeaves } from "@/utils/panelTree";
import { currentAgentsView } from "@/store/agentsBridge";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { loadConnections } from "@/services/storage";
import { currentSettingsView } from "@/store/settingsBridge";
import { errorMessage } from "@/utils/errorMessage";
import { createLayoutCommit } from "./layoutCommit";
import {
  emptyRestoreOutcome,
  isSavedInWorkspace,
  type SkippedRestoreTab,
} from "@/utils/workspaceTabKinds";
import type { WorkspaceSaveResult } from "@/components/WorkspaceSidebar/workspaceSaveConfirm";
import {
  announceSkippedRestoreTabs,
  nothingToLaunchReason,
  shownGroupIndex,
} from "../restoredLayout";
import { announce } from "@/services/announcer";
import { t, tf } from "@/i18n/catalog";
import { quoteName } from "@/utils/joinWords";
import { assessLayoutReplace, type LayoutLoss } from "@/utils/layoutReplaceGuard";
import { openLayoutKey, workspaceLayoutKey } from "@/utils/workspaceLayoutKey";

/** A workspace launch waiting on confirmation, and what it would lose (#8542). */
export interface PendingWorkspaceLaunch {
  id: string;
  name: string;
  loss: LayoutLoss;
  /**
   * The active workspace is reopened as saved (#9152): the confirm says
   * "Revert to saved" and asks even when nothing else would be lost, since the
   * changes to the open layout are.
   */
  revert?: boolean;
}

/** What a launch request asks for beyond the plain launch (#9152). */
export interface LaunchWorkspaceOptions {
  /** Reopen the active workspace as saved: always confirmed. */
  revert?: boolean;
}

/** A loss with nothing in it: a revert asks even when no session ends (#9152). */
const NO_LOSS: LayoutLoss = { liveCount: 0, runningCount: 0, rows: { sessions: [], editors: [] } };

/** Debounce timer for auto-saving the last session on layout changes. */

/**
 * Layout-persistence slice (appStore god-module split via
 * #2881): launching and saving workspaces, and the last-session save / restore /
 * clear lifecycle with its `ask`-mode restore prompt.
 *
 * Extracted verbatim from the monolithic root store as a behavior-preserving
 * Zustand slice. Cross-domain calls go through `get()`, so call order is
 * unchanged. The layout commit helpers (`setLayoutLocal`, `setAndReseed`, …) come
 * from {@link createLayoutCommit}, bound to this store's `set` / `get`.
 */
export interface LayoutPersistenceSlice {
  /**
   * The id of the workspace whose launch is currently in flight, or `null` when
   * none is launching. Used to refuse re-entrant launches (double-click /
   * repeated Play) with a toast, to mark the launching row and to say
   * "Launching …" in the status bar (#9276).
   */
  launchingWorkspaceId: string | null;

  launchWorkspace: (workspaceId: string) => Promise<void>;

  /**
   * A workspace launch waiting on the user's confirmation because replacing
   * the layout would end live sessions or discard unsaved editors (#8542).
   * Rendered by the app-level `ConfirmWorkspaceLaunchDialog`; `loss` says what
   * would be lost. Null when no confirmation is pending.
   */
  pendingWorkspaceLaunch: PendingWorkspaceLaunch | null;

  setPendingWorkspaceLaunch: (req: PendingWorkspaceLaunch | null) => void;

  /**
   * The single guarded entry point for a user-initiated workspace launch
   * (sidebar, command palette, forwarded `--workspace`). When replacing the
   * layout would lose something ({@link assessLayoutReplace}: a live session or
   * an unsaved editor in any group) it raises {@link pendingWorkspaceLaunch}
   * instead of launching; otherwise it launches directly. Only the startup CLI
   * path calls {@link launchWorkspace} directly, since nothing is live at boot.
   *
   * The active workspace whose open tabs still match its saved layout is not
   * launched again (#9152): that would only end every session to reopen the
   * same tabs. Its tabs are shown instead. With `revert` it is reopened as
   * saved, always after a confirm.
   */
  requestLaunchWorkspace: (workspaceId: string, options?: LaunchWorkspaceOptions) => void;

  /**
   * Open a workspace in new windows (#9152), keeping this window's tabs and
   * sessions running: each window the workspace saved opens as a new window
   * and hydrates its tab groups there, through the multi-window restore
   * payload. Nothing in this window is torn down.
   */
  launchWorkspaceInNewWindow: (workspaceId: string) => Promise<void>;

  /**
   * scope "all" captures all tab groups; "active" captures only the active group.
   *
   * When `overwriteId` is supplied the current layout is written under that
   * existing workspace's id — a genuine in-place update (the backend upserts by
   * id) rather than a second, indistinguishable workspace with the same name.
   * Omit it to mint a fresh workspace.
   *
   * Resolves to what was saved (#8953): the tab count and the titles of the
   * open tabs a workspace cannot hold, for the save's confirmation.
   */
  saveCurrentAsWorkspace: (
    name: string,
    scope: "all" | "active",
    description?: string,
    overwriteId?: string
  ) => Promise<WorkspaceSaveResult>;

  // Last session (auto-saved layout restored on startup)
  /**
   * True while a restore/launch is settling (#1146). While set,
   * {@link scheduleLastSessionSave} is a no-op so a mid-restore snapshot — where
   * some tabs are still connecting or in agent-error — cannot be captured and
   * persisted over the previously-good last session. Cleared once the restored
   * cohort settles — every tab connected or failed (#4387) — with a generous
   * safety timeout as the backstop (see beginRestoreGuard).
   */
  restoreInProgress: boolean;

  /** Capture the current tab groups/layout and persist them as the last session. */
  saveLastSession: () => Promise<void>;

  /** Debounced wrapper around {@link saveLastSession} for high-frequency layout changes. */
  scheduleLastSessionSave: () => void;

  /**
   * Restore the persisted last session into the live layout. Returns true if a
   * session was restored. When `selectedIndices` is given, only the tabs at
   * those flat indices (as produced by `summarizeLastSession`) are restored —
   * the partial-restore path from the restore dialog (#1931).
   */
  restoreLastSession: (selectedIndices?: readonly number[]) => Promise<boolean>;

  /** Clear the persisted last session (e.g. when restore-on-startup is disabled). */
  clearLastSession: () => Promise<void>;

  /**
   * Pending "restore previous session?" prompt for `ask` mode: a summary of the
   * stored last session shown by the {@link SessionRestoreDialog}. `null` when
   * no prompt is showing.
   */
  restorePrompt: RestorePrompt | null;

  /**
   * `ask`-mode startup step: peek the stored last session and, when it has
   * tabs, raise {@link restorePrompt} so the dialog can offer to restore. A
   * no-op when nothing is stored.
   */
  promptRestore: () => Promise<void>;

  /**
   * Rebuild the pending {@link restorePrompt} from the connections that are
   * loaded now (#9378). The prompt waits while the unlock or recovery dialog is
   * open (#9369), but it was built before that dialog closed, so it may list
   * tabs against connections that had not loaded or were reset. The
   * {@link SessionRestoreDialog} calls this once that dialog closes: it reloads
   * the connections from disk and summarizes the stored session again, so a
   * tab whose connection is gone reads "connection deleted" (#8957) instead of
   * failing on reopen. A no-op when no prompt is pending.
   */
  refreshRestorePrompt: () => Promise<void>;

  /**
   * Resolve the restore prompt with "Restore": optionally persist
   * `restoreLastSessionMode: "always"` (when `remember`), then restore the
   * stored session. `selectedIndices` restricts the restore to the checked tabs
   * (#1931); omitting it restores every stored tab.
   */
  confirmRestorePrompt: (remember: boolean, selectedIndices?: readonly number[]) => Promise<void>;

  /**
   * Resolve the restore prompt with the explicit "Start fresh" button:
   * optionally persist `restoreLastSessionMode: "never"` (when `remember`) and
   * close the prompt. The stored session is NOT cleared here — it stays on disk
   * until the next layout save replaces it, so a crash right after Start fresh
   * does not lose it (#5155).
   */
  dismissRestorePrompt: (remember: boolean) => Promise<void>;

  /**
   * Passive dismissal of the restore prompt (Escape / backdrop click): close
   * the prompt without deciding anything (#5155). The stored session is kept,
   * "Don't ask again" is ignored, and the user is asked again on the next
   * launch. Sets {@link lastSessionHeld} so an empty-layout auto-save cannot
   * wipe the deferred snapshot; the first save with real tabs replaces it.
   */
  deferRestorePrompt: () => void;

  /**
   * True while a deferred stored session must survive empty-layout saves
   * (see {@link deferRestorePrompt}). Cleared by the first save that persists
   * at least one tab.
   */
  lastSessionHeld: boolean;
}

export const createLayoutPersistenceSlice: StateCreator<
  AppState,
  [],
  [],
  LayoutPersistenceSlice
> = (set, get) => {
  const { curLayout, setAndReseed } = createLayoutCommit(set, get);
  /**
   * Whether the open tabs are `workspaceId` as saved (#9152): it is the active
   * workspace and its layout has not changed since it was launched or saved.
   */
  const isOpenAsSaved = (workspaceId: string): boolean => {
    const baseline = get().activeWorkspaceBaseline;
    if (baseline?.id !== workspaceId) return false;
    const key = openLayoutKey(curLayout(), currentConnectionsView().connections, get().tabColors);
    return key === baseline.key;
  };
  /** A listed workspace's name, for what a launch says. */
  const workspaceNameOf = (workspaceId: string): string =>
    get().workspaces.find((ws) => ws.id === workspaceId)?.name ?? "this workspace";
  /**
   * In-flight guard (#1146): launching a workspace awaits several
   * multi-second phases (credential unlock, agent connects). Without it a
   * second double-click / Play press starts a concurrent launch, racing the
   * two `set(...)` calls and orphaning sessions. A launch request (of this or
   * any other workspace) while one runs is refused, and says so in a toast
   * (#9276): the launch happens off-screen, so the press would read as lost.
   * `true` when it was refused.
   */
  const refuseWhileLaunching = (workspaceId: string): boolean => {
    const launching = get().launchingWorkspaceId;
    if (launching === null) return false;
    frontendLog("workspace", `launch of ${workspaceId} ignored: a launch is already in flight`);
    // toast-policy: explains-outcome — the press did nothing, and this says why
    toast.info(tf("workspace.launching.ignored", { name: quoteName(workspaceNameOf(launching)) }), {
      id: "workspace-still-launching",
      description: t("workspace.launching.ignoredDetail"),
      testId: "workspace-still-launching",
    });
    return true;
  };
  /**
   * A launch that opens nothing (#1146, #9277): the toast says why, from the
   * tabs the build skipped, and offers the workspace's editor, the one place
   * to fix it.
   */
  const announceNothingToLaunch = (
    definition: { id: string; name: string },
    skipped: readonly SkippedRestoreTab[]
  ) => {
    frontendLog("workspace", `"${definition.name}" produced no launchable tabs`);
    // toast-policy: explains-outcome — nothing opens, and this says why
    toast.info(tf("workspace.noTabs.title", { name: quoteName(definition.name) }), {
      id: "workspace-no-launchable-tabs",
      description: nothingToLaunchReason(skipped),
      action: {
        label: t("workspace.noTabs.edit"),
        onClick: () => get().openWorkspaceEditorTab(definition.id),
      },
      testId: "workspace-no-launchable-tabs",
    });
  };
  return {
    // Workspaces — `workspaces` / `activeWorkspaceName` state and the
    // `loadWorkspaces` / `saveWorkspaceToBackend` / `deleteWorkspaceFromBackend`
    // / `duplicateWorkspaceInBackend` CRUD actions are provided by
    // createWorkspacesSlice (extracted under #2077 via #2881).
    // This slice holds the layout-entangled launch / save actions.
    launchingWorkspaceId: null,

    pendingWorkspaceLaunch: null,

    setPendingWorkspaceLaunch: (req) => set({ pendingWorkspaceLaunch: req }),

    requestLaunchWorkspace: (workspaceId, options) => {
      // One launch at a time (#9276): a second one says so before any confirm.
      if (refuseWhileLaunching(workspaceId)) return;
      const revert = options?.revert === true;
      // The open tabs already are this workspace as saved (#9152): show them.
      if (!revert && isOpenAsSaved(workspaceId)) {
        void showOpenTabs();
        return;
      }
      const tabs = getComposedLayout(get()).tabGroups.flatMap((g) =>
        getAllLeaves(g.rootPanel).flatMap((l) => l.tabs)
      );
      const loss = assessLayoutReplace(tabs, get());
      if (loss || revert) {
        const workspace = get().workspaces.find((ws) => ws.id === workspaceId);
        set({
          pendingWorkspaceLaunch: {
            id: workspaceId,
            name: workspace?.name ?? "this workspace",
            loss: loss ?? NO_LOSS,
            ...(revert ? { revert: true } : {}),
          },
        });
        return;
      }
      void get().launchWorkspace(workspaceId);
    },

    launchWorkspaceInNewWindow: async (workspaceId) => {
      try {
        const definition = await apiLoadWorkspace(workspaceId);
        // #4434: this machine's confirmations of imported commands and inline
        // configs apply here too; whatever is unconfirmed stays held.
        const trustedGroups = await resolveImportTrust(
          definition.tabGroups,
          currentSettingsView().workspaceImportAllowlist,
          unconfirmedConnectionCheck(currentConnectionsView().connections)
        );
        // Every saved window that holds tabs opens as a new one; the saved
        // main window too, since this window keeps its own tabs.
        const windows = planWindowRestore(trustedGroups, definition.windows).filter(
          (entry) => entry.tabGroups.length > 0
        );
        if (windows.length === 0) {
          announceNothingToLaunch(definition, []);
          return;
        }
        for (const entry of windows) {
          // The saved main window's place is this window's: let it open beside.
          const geometry = entry.isMain ? undefined : entry.geometry;
          await openWindow(undefined, { tabGroups: entry.tabGroups }, undefined, geometry);
        }
      } catch (err) {
        frontendLog(
          "workspace",
          `Failed to open workspace ${workspaceId} in a new window: ${errorMessage(err)}`
        );
        toast.failure({
          title: "Couldn't open workspace in a new window",
          reason: err,
          retry: () => void get().launchWorkspaceInNewWindow(workspaceId),
        });
      }
    },

    launchWorkspace: async (workspaceId) => {
      // The in-flight guard (#1146): one launch at a time.
      if (refuseWhileLaunching(workspaceId)) return;
      set({ launchingWorkspaceId: workspaceId });
      // Screen readers hear it start, wherever it came from (#9276); the row's
      // mark and the status bar show it.
      announce(tf("workspace.launching", { name: quoteName(workspaceNameOf(workspaceId)) }));
      try {
        const definition = await apiLoadWorkspace(workspaceId);
        const state = get();

        // Collect every tab def referenced in this workspace once.
        const allTabDefs = definition.tabGroups.flatMap((g) =>
          getWorkspaceLeaves(g.layout).flatMap((leaf) => leaf.tabs)
        );

        // Collect disconnected agents referenced by agentRef tabs that use stored credentials.
        const referencedAgentIds = new Set(
          allTabDefs.filter((t) => t.agentRef).map((t) => t.agentRef!.agentId)
        );
        const disconnectedAgentsNeedingCreds = currentAgentsView().remoteAgents.filter((agent) => {
          if (!referencedAgentIds.has(agent.id)) return false;
          if (agent.connectionState === "connected") return false;
          // The Save box decides whether a stored secret is read (#6977).
          return (
            (agent.config.authMethod === "password" || agent.config.authMethod === "key") &&
            (agent.config.savePassword === true || Boolean(agent.config.credentialRef))
          );
        });

        // Before opening any tabs, check whether the credential store needs to be
        // unlocked for any connection in this workspace. If so, prompt once upfront
        // so that all tabs can connect immediately after unlock rather than failing
        // and prompting individually.
        const credStatus = state.credentialStoreStatus;
        if (credStatus?.mode === "master_password" && credStatus?.status === "locked") {
          const needsStoredCredential =
            allTabDefs.some((tabDef) => {
              if (!tabDef.connectionRef) return false;
              const saved = currentConnectionsView().connections.find(
                (c) => c.id === tabDef.connectionRef
              );
              if (!saved) return false;
              const authMethod = readConfigString(saved.config, "authMethod");
              const savePassword = readConfigBoolean(saved.config, "savePassword");
              const credentialRef = readConfigString(saved.config, "credentialRef");
              // The Save box decides whether a stored secret is read (#6963).
              return (
                (authMethod === "password" || authMethod === "key") &&
                (savePassword === true || Boolean(credentialRef))
              );
            }) || disconnectedAgentsNeedingCreds.length > 0;
          if (needsStoredCredential) {
            const unlocked = await get().requestUnlock();
            if (!unlocked) return;
          }
        }

        // Connect any disconnected agents that have stored credentials so that
        // buildTabGroupsFromWorkspace can resolve their tabs to live terminals.
        //
        // `connectRemoteAgent` no longer writes `connectionState` or refreshes
        // sessions (single-writer rule, #1234) — those now flow through the
        // async `agent-state-change` event, which may not have landed by the
        // time this returns. This restore path builds the layout synchronously,
        // so it tracks which agents connected (the request resolved) and drives
        // the build off that set rather than the not-yet-updated store state.
        const justConnectedAgentIds = new Set<string>();
        if (disconnectedAgentsNeedingCreds.length > 0) {
          await Promise.all(
            disconnectedAgentsNeedingCreds.map(async (agent) => {
              try {
                const resolution = await resolveConnectionCredential(
                  agent.id,
                  agent.config.authMethod,
                  agent.config.savePassword === true,
                  agent.config.credentialRef
                );
                const password =
                  resolution.usedStoredCredential && resolution.password
                    ? resolution.password
                    : undefined;
                await get().connectRemoteAgent(agent.id, password);
                justConnectedAgentIds.add(agent.id);
              } catch (err) {
                // Connection failure is surfaced as agent-error tabs below; keep
                // the cause, which those tabs do not carry (#4520).
                frontendLog(
                  "workspace",
                  `restore: agent ${agent.id} did not connect: ${errorMessage(err)}`
                );
              }
            })
          );
          // Populate sessions/definitions for the agents we just connected so
          // buildTabGroupsFromWorkspace can resolve their tabs now — the
          // event-driven refresh is fire-and-forget and may not have run yet.
          await Promise.all([...justConnectedAgentIds].map((id) => get().refreshAgentSessions(id)));
        }

        // After the store is unlocked (or was already unlocked), resolve stored
        // credentials for all referenced connections. Inject resolved passwords
        // into the connection configs so that Terminal.tsx can connect immediately
        // without the backend having to prompt interactively.
        const referencedIds = new Set(
          allTabDefs.filter((t) => t.connectionRef).map((t) => t.connectionRef!)
        );
        const resolvedConnections = await Promise.all(
          currentConnectionsView().connections.map(async (conn) => {
            if (!referencedIds.has(conn.id)) return conn;
            const cfg = conn.config.config;
            const authMethod = readConfigString(conn.config, "authMethod");
            const savePassword = readConfigBoolean(conn.config, "savePassword");
            if (!authMethod) return conn;
            const resolution = await resolveConnectionCredential(
              conn.id,
              authMethod,
              savePassword,
              readConfigString(conn.config, "credentialRef"),
              conn.sourceFile
            );
            if (!resolution.usedStoredCredential || !resolution.password) return conn;
            return {
              ...conn,
              config: {
                ...conn.config,
                config: { ...cfg, password: resolution.password },
              },
            };
          })
        );

        // Re-read agent state so newly-connected agents are reflected in tab
        // resolution. Agents we connected in this pass are treated as connected
        // even if their `agent-state-change` "connected" event has not yet
        // updated the store (single-writer rule, #1234): a resolved connect
        // request means the backend is connected.
        const freshAgentsView = currentAgentsView();
        const agentContext = {
          agents: freshAgentsView.remoteAgents.map((a) => ({
            id: a.id,
            name: a.name,
            connected: a.connectionState === "connected" || justConnectedAgentIds.has(a.id),
          })),
          definitions: freshAgentsView.agentDefinitions,
        };

        // Window dimension (#1925): spawn + hydrate the workspace's saved
        // secondary windows and build only the main window's groups here. A
        // legacy single-window workspace spawns nothing and builds every group.
        // #4434: apply this machine's confirmations of imported commands and
        // inline configs; whatever is still unconfirmed stays held, in every
        // window the layout spans.
        const trustedGroups = await resolveImportTrust(
          definition.tabGroups,
          currentSettingsView().workspaceImportAllowlist,
          unconfirmedConnectionCheck(resolvedConnections)
        );
        const plan = planWindowRestore(trustedGroups, definition.windows);
        const mainGroups = await restoreWindowedLayout(plan);
        const outcome = emptyRestoreOutcome();
        const builtGroups = buildTabGroupsFromWorkspace(
          mainGroups,
          resolvedConnections,
          state.defaultShell,
          agentContext,
          outcome
        );
        // #1146: a workspace that builds no launchable tabs (e.g. its
        // referenced connections were all deleted, or it was saved empty) used
        // to return silently, leaving the user with an unchanged window and no
        // explanation. `buildTabGroupsFromWorkspace` maps one group per def, so
        // "empty" means either zero groups or zero tabs across every group.
        const builtTabCount = builtGroups.reduce(
          (n, g) => n + getAllLeaves(g.rootPanel).reduce((m, leaf) => m + leaf.tabs.length, 0),
          0
        );
        if (builtGroups.length === 0 || builtTabCount === 0) {
          frontendLog(
            "workspace",
            `launchWorkspace(${workspaceId}): "${definition.name}" produced no launchable tabs`
          );
          announceNothingToLaunch(definition, outcome.skipped);
          // Text lost with a tab still gets its own warning (#8359).
          announceSkippedRestoreTabs(outcome.skipped.filter((tab) => tab.lostText));
          return;
        }
        // Show the group that was shown when the workspace was saved (#7057).
        const firstGroup = builtGroups[shownGroupIndex(mainGroups)];
        // Make this the active workspace BEFORE its tabs connect, so the
        // backend merges its default directory / env into the new local shells
        // and every window applies its theme / font overrides live.
        await activateWorkspace(definition.id);
        // #1146: tear down the currently-open live sessions BEFORE the
        // `set` replaces the layout, otherwise their PTY/SSH/agent sessions are
        // dropped from the store and orphaned into the Open Connections panel.
        teardownAllSessions(get());
        // #1146: raise the guard BEFORE placing the layout so the
        // auto-save subscription that fires from this `set` — and the per-tab
        // connects that follow — do not persist a mid-launch snapshot over the
        // previously-good session.
        beginRestoreGuard(set);
        setAndReseed({
          tabGroups: builtGroups,
          activeTabGroupId: firstGroup.id,
          rootPanel: firstGroup.rootPanel,
          activePanelId: firstGroup.activePanelId,
          activeWorkspaceName: definition.name,
          // Track every restored tab — including `agent-error` — in the by-id
          // content map so it resolves from `tabContent` (#2539).
          tabContent: tabContentFromGroups(builtGroups),
          tabColors: { ...get().tabColors, ...outcome.tabColors },
          tabTerminalOptions: { ...get().tabTerminalOptions, ...outcome.tabTerminalOptions },
        });
        // What the open tabs are compared with to say "changed" (#8956).
        set({
          activeWorkspaceBaseline: {
            id: definition.id,
            key: openLayoutKey(curLayout(), currentConnectionsView().connections, get().tabColors),
          },
        });
        announceSkippedRestoreTabs(outcome.skipped);
        // #1146: register the placed tabs as a cohort so a single
        // summary toast fires once every tab has connected or failed.
        const { pendingTabIds, preFailedCount } = collectRestoreCohort(builtGroups);
        get().beginRestoreCohort(pendingTabIds, preFailedCount);
      } catch (err) {
        // #1146: a failed load used to be a silent console.error, so a
        // launch that could not open anything looked like nothing happened.
        frontendLog("workspace", `Failed to launch workspace ${workspaceId}: ${errorMessage(err)}`);
        toast.failure({
          title: "Couldn't launch workspace",
          reason: err,
          retry: () => void get().launchWorkspace(workspaceId),
        });
      } finally {
        set({ launchingWorkspaceId: null });
      }
    },

    saveCurrentAsWorkspace: async (name, scope, description, overwriteId) => {
      try {
        const state = curLayout();
        const activeGroup = state.tabGroups.find((g) => g.id === state.activeTabGroupId);
        // "active" scope saves only this window's active group — inherently a
        // single-window layout, so stamp it directly (legacy shape when it is the
        // main window). Full scope aggregates every open window (#1905/#1925) so a
        // saved multi-window layout restores its window arrangement.
        let stampedGroups: WorkspaceTabGroupDef[];
        // This window's groups as saved, keyed for the "changed" state (#8956).
        let savedKey: string;
        let windows: WorkspaceWindowDef[] | undefined;
        const capturedGroups = scope === "active" && activeGroup ? [activeGroup] : state.tabGroups;
        // The open tabs a workspace cannot hold (Settings, …), named in the
        // save's confirmation (#8953) instead of vanishing silently.
        const skippedTabs = capturedGroups
          .flatMap((g) =>
            getAllLeaves(g.id === state.activeTabGroupId ? state.rootPanel : g.rootPanel)
          )
          .flatMap((leaf) => leaf.tabs)
          .filter((tab) => !isSavedInWorkspace(tab))
          .map((tab) => tab.title);
        if (scope === "active" && activeGroup) {
          const tabGroups = captureAllTabGroups(
            [activeGroup],
            state.activeTabGroupId,
            state.rootPanel,
            currentConnectionsView().connections,
            { tabColors: get().tabColors, activePanelId: state.activePanelId }
          );
          savedKey = workspaceLayoutKey(tabGroups);
          stampedGroups = stampWindowId(tabGroups, currentWindowLabel());
          windows = buildWindowsMeta(stampedGroups);
        } else {
          const tabGroups = captureAllTabGroups(
            state.tabGroups,
            state.activeTabGroupId,
            state.rootPanel,
            currentConnectionsView().connections,
            { tabColors: get().tabColors, activePanelId: state.activePanelId }
          );
          savedKey = workspaceLayoutKey(tabGroups);
          const activeGroupIndex = Math.max(
            0,
            state.tabGroups.findIndex((g) => g.id === state.activeTabGroupId)
          );
          ({ tabGroups: stampedGroups, windows } = await captureAllWindows(
            tabGroups,
            activeGroupIndex
          ));
        }
        // Reuse the caller-provided id to overwrite an existing same-named
        // workspace in place; otherwise mint a fresh one.
        const id = overwriteId ?? newId("ws");
        // Overwriting in place re-captures only the layout: keep the workspace's
        // settings overrides instead of silently dropping them.
        const settings = overwriteId ? await loadExistingWorkspaceSettings(overwriteId) : undefined;
        await apiSaveWorkspace({
          id,
          name,
          description,
          tabGroups: stampedGroups,
          ...(windows ? { windows } : {}),
          ...(settings ? { settings } : {}),
        });
        await get().loadWorkspaces();
        set({ activeWorkspaceName: name, activeWorkspaceBaseline: { id, key: savedKey } });
        await activateWorkspace(id);
        const tabCount = stampedGroups.reduce((n, g) => n + countWorkspaceTabs(g.layout), 0);
        return { id, name, tabCount, skippedTabs };
      } catch (err) {
        frontendLog(
          "app_store",
          `Failed to save current layout as workspace: ${errorMessage(err)}`
        );
        throw err;
      }
    },

    restoreInProgress: false,

    saveLastSession: async () => {
      // Respect the setting at save time so toggling it takes effect immediately.
      // "never" means the user does not want a session kept, so skip the write.
      if ((await resolveRestoreMode(currentSettingsView())) === "never") return;
      const state = curLayout();
      const ownGroups = captureAllTabGroups(
        state.tabGroups,
        state.activeTabGroupId,
        state.rootPanel,
        currentConnectionsView().connections,
        { tabColors: get().tabColors, activePanelId: state.activePanelId }
      );
      const activeGroupIndex = Math.max(
        0,
        state.tabGroups.findIndex((g) => g.id === state.activeTabGroupId)
      );
      // Window dimension (#1905/#1925): aggregate every open window's reported
      // layout slice into one windowId-stamped document so a multi-window session
      // restores its window arrangement. This also refreshes the main window's own
      // slice in the backend authority. Falls back to this window's groups only if
      // aggregation is unavailable — a single-window app then produces the
      // byte-identical legacy shape (no windowId, no windows set).
      const { tabGroups: stampedGroups, windows } = await captureAllWindows(
        ownGroups,
        activeGroupIndex
      );
      // Only persist when there is at least one real tab to restore across every
      // window. An empty payload tells the backend to clear the stored session.
      const totalTabs = stampedGroups.reduce(
        (n, g) => n + getWorkspaceLeaves(g.layout).reduce((m, leaf) => m + leaf.tabs.length, 0),
        0
      );
      // #5155: an empty payload clears the stored session, so never send one
      // while that session is still undecided (prompt open) or was deferred via
      // Escape / backdrop — the snapshot must survive until real work replaces it.
      if (totalTabs === 0 && (get().restorePrompt !== null || get().lastSessionHeld)) return;
      try {
        await apiSaveLastSession({
          version: "1",
          tabGroups: totalTabs > 0 ? stampedGroups : [],
          activeGroupIndex,
          ...(totalTabs > 0 && windows ? { windows } : {}),
        });
        if (totalTabs > 0 && get().lastSessionHeld) set({ lastSessionHeld: false });
      } catch (err) {
        frontendLog("app_store", `Failed to save last session: ${errorMessage(err)}`);
        // Auto-save fires on every layout change (debounced); use a stable id so
        // repeated failures collapse into a single, replaceable toast.
        toast.failure({
          title: `Couldn't save session`,
          reason: err,
          id: "last-session-save-error",
        });
      }
    },

    scheduleLastSessionSave: () => {
      // #1146: while a restore/launch is settling, a manual tab action
      // or an in-flight per-tab connect fires this via the layout subscription.
      // Saving now would recapture the whole live tree — including tabs still
      // connecting or in agent-error — over the previously-good session. Skip it
      // until the restored cohort settles (see beginRestoreGuard).
      if (get().restoreInProgress) return;
      debounceWrite("last-session", LAST_SESSION_SAVE_DEBOUNCE_MS, () => get().saveLastSession());
    },

    restoreLastSession: async (selectedIndices) => {
      try {
        const loaded = await apiLoadLastSession();
        if (!loaded || loaded.tabGroups.length === 0) return false;
        // Partial restore (#1931): prune the stored session to the tabs the user
        // checked before building anything. An empty selection restores nothing.
        const session = selectedIndices
          ? await filterSessionBySelection(loaded, new Set(selectedIndices))
          : loaded;
        if (session.tabGroups.length === 0) return false;
        const state = get();
        // Agents are all disconnected at startup, so agentRef tabs resolve to
        // agent-error tabs rather than silently disappearing.
        const agentsView = currentAgentsView();
        const agentContext = {
          agents: agentsView.remoteAgents.map((a) => ({
            id: a.id,
            name: a.name,
            connected: a.connectionState === "connected",
          })),
          definitions: agentsView.agentDefinitions,
        };
        // Window dimension (#1925): partition the saved groups by window, spawn +
        // hydrate the saved secondary windows, and build only the main window's
        // groups into THIS window. A legacy session has a single main entry, so
        // this spawns nothing and restores every group here (back-compat path).
        // #4434: a held imported command or inline config stays held across a
        // restart unless it was confirmed in the meantime.
        // #6065: and a saved connection changed elsewhere since it was confirmed
        // here (a restore, an import, a synced file) does not reopen unasked.
        const trustedGroups = await resolveImportTrust(
          session.tabGroups,
          currentSettingsView().workspaceImportAllowlist,
          unconfirmedConnectionCheck(currentConnectionsView().connections)
        );
        const plan = planWindowRestore(trustedGroups, session.windows);
        if (hasWindowDimension(session.tabGroups, session.windows)) {
          frontendLog("multi_window", `restoreLastSession: restoring ${plan.length} saved windows`);
        }
        const orderedGroups = await restoreWindowedLayout(plan);
        const outcome = emptyRestoreOutcome();
        const builtGroups = buildTabGroupsFromWorkspace(
          orderedGroups,
          currentConnectionsView().connections,
          state.defaultShell,
          agentContext,
          outcome
        );
        // #1146: a stored session whose tabs all fail to build (e.g.
        // every referenced connection was deleted) used to return silently,
        // leaving the user at an empty window indistinguishable from "nothing
        // was saved". `buildTabGroupsFromWorkspace` maps one group per def, so
        // "empty" means either zero groups or zero tabs across every group.
        const builtTabCount = builtGroups.reduce(
          (n, g) => n + getAllLeaves(g.rootPanel).reduce((m, leaf) => m + leaf.tabs.length, 0),
          0
        );
        if (builtGroups.length === 0 || builtTabCount === 0) {
          frontendLog(
            "workspace",
            "restoreLastSession: stored session produced no launchable tabs"
          );
          // toast-policy: explains-outcome — nothing opens, and this says why
          toast.info("Previous session had no launchable tabs");
          announceSkippedRestoreTabs(outcome.skipped);
          return false;
        }
        // The group saved as shown (#7057), else the stored active index.
        const activeGroup = builtGroups[shownGroupIndex(orderedGroups, session.activeGroupIndex)];
        // #3517: re-activate the session's workspace BEFORE its tabs connect so
        // its overrides (theme / font, and the default directory / env of new
        // local shells) are in effect again. A workspace deleted since is
        // rejected by the backend and logged, leaving none active; the next save
        // then drops the stale id. Skipped when it is already active (the
        // backend re-activates it at startup in "always" mode).
        const sessionWorkspaceId = loaded.activeWorkspaceId;
        if (sessionWorkspaceId && getActiveWorkspace()?.id !== sessionWorkspaceId) {
          await activateWorkspace(sessionWorkspaceId);
        }
        // #1146: tear down any currently-open live sessions BEFORE the
        // `set` replaces the layout (e.g. a CLI-opened workspace at startup that
        // runs before restore), otherwise those sessions are orphaned.
        teardownAllSessions(get());
        // #1146: raise the guard BEFORE placing the layout so the
        // auto-save subscription that fires from this very `set` — and the
        // per-tab connects that follow — are skipped until the cohort settles.
        beginRestoreGuard(set);
        setAndReseed({
          tabGroups: builtGroups,
          activeTabGroupId: activeGroup.id,
          rootPanel: activeGroup.rootPanel,
          activePanelId: activeGroup.activePanelId,
          // Track every restored tab — including `agent-error` — in the by-id
          // content map so it resolves from `tabContent` (#2539).
          tabContent: tabContentFromGroups(builtGroups),
          tabColors: { ...get().tabColors, ...outcome.tabColors },
          tabTerminalOptions: { ...get().tabTerminalOptions, ...outcome.tabTerminalOptions },
        });
        announceSkippedRestoreTabs(outcome.skipped);
        // #1146: register the placed tabs as a cohort so a single
        // summary toast fires once every tab has connected or failed.
        const { pendingTabIds, preFailedCount } = collectRestoreCohort(builtGroups);
        get().beginRestoreCohort(pendingTabIds, preFailedCount);
        return true;
      } catch (err) {
        // #1146: a corrupt/failed last-session load used to be a silent
        // console.error, so a user who had a populated session opened to a blank
        // window with no explanation. Surface a recoverable error toast.
        frontendLog("workspace", `Failed to restore last session: ${errorMessage(err)}`);
        toast.failure({ title: "Couldn't restore the last session", reason: err });
        return false;
      }
    },

    clearLastSession: async () => {
      cancelDebouncedWrite("last-session");
      try {
        await apiClearLastSession();
      } catch (err) {
        frontendLog("app_store", `Failed to clear last session: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't clear saved session`, reason: err });
      }
    },

    restorePrompt: null,

    lastSessionHeld: false,

    promptRestore: async () => {
      try {
        const session = await apiLoadLastSession();
        if (!session || session.tabGroups.length === 0) return;
        // Pass loaded connections so `connectionRef` tabs resolve a host/serial
        // target for the reachability probe (connections are loaded before this
        // runs at startup).
        const summary = await summarizeLastSession(session, currentConnectionsView().connections);
        // Nothing launchable → treat as "no session" and stay silent.
        if (summary.tabCount === 0) return;
        set({ restorePrompt: summary });
        // Probe each target's reachability in the background and patch the
        // prompt so the dialog can flag unavailable tabs (#1931).
        void probeRestorePromptReachability(summary, get, set);
      } catch (err) {
        // A corrupt/failed load must not wedge startup — surface it like a
        // failed restore and start fresh.
        frontendLog("workspace", `Failed to load last session for prompt: ${errorMessage(err)}`);
        toast.failure({ title: "Couldn't load the previous session", reason: err });
      }
    },

    refreshRestorePrompt: async () => {
      const pending = get().restorePrompt;
      if (!pending) return;
      // The connections as they are now on disk: after an unlock or a reset the
      // region may still lag behind, and a failed reload keeps what it holds.
      let connections = currentConnectionsView().connections;
      try {
        connections = (await loadConnections()).connections;
      } catch (err) {
        frontendLog("workspace", `Reload before the restore prompt failed: ${errorMessage(err)}`);
      }
      try {
        const session = await apiLoadLastSession();
        // The prompt was answered or replaced meanwhile.
        if (get().restorePrompt !== pending) return;
        const summary =
          session && session.tabGroups.length > 0
            ? await summarizeLastSession(session, connections)
            : null;
        if (get().restorePrompt !== pending) return;
        // Nothing left to reopen: close the prompt the same way as when no
        // session was stored.
        if (!summary || summary.tabCount === 0) {
          set({ restorePrompt: null });
          return;
        }
        set({ restorePrompt: summary });
        void probeRestorePromptReachability(summary, get, set);
      } catch (err) {
        // Keep the prompt as it was: it still reopens what it can.
        frontendLog("workspace", `Failed to rebuild the restore prompt: ${errorMessage(err)}`);
      }
    },

    confirmRestorePrompt: async (remember, selectedIndices) => {
      const state = get();
      if (remember) {
        await state.updateSettingsWith((s) => ({ ...s, restoreLastSessionMode: "always" }));
      }
      set({ restorePrompt: null });
      await get().restoreLastSession(selectedIndices);
    },

    dismissRestorePrompt: async (remember) => {
      const state = get();
      if (remember) {
        await state.updateSettingsWith((s) => ({ ...s, restoreLastSessionMode: "never" }));
      }
      // #5155: no clear here. The snapshot is replaced by the next layout save
      // (an empty layout saves an empty session, which the backend treats as a
      // clear), so a crash before then keeps it; with `remember` the mode is
      // now "never" and the next startup drops it.
      set({ restorePrompt: null, lastSessionHeld: false });
    },

    deferRestorePrompt: () => {
      set({ restorePrompt: null, lastSessionHeld: true });
    },
  };
};
