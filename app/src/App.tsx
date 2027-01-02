import { useEffect } from "react";
import { initActiveWorkspaceSync } from "@/services/workspaceSettings";
import { ActivityBar } from "@/components/ActivityBar";
import { Sidebar } from "@/components/Sidebar";
import { SidebarDrawer } from "@/components/Sidebar/SidebarDrawer";
import { StatusBar } from "@/components/StatusBar";
import { TransferQueue } from "@/components/TransferQueue";
import { FileManagerOffer } from "@/components/FileManagerOffer";
import { BottomBannerRegion } from "@/components/BottomBanners";
import {
  AgentCrashReportNotice,
  CrashReportNotice,
  CrashReportViewer,
  DiagnosticsExportDialog,
} from "@/components/Diagnostics";
import { ReportProblemDialog } from "@/components/Help";
import { TerminalView } from "@/components/Terminal";
import { PasswordPrompt } from "@/components/PasswordPrompt";
import { CredentialStorageChooser } from "@/components/CredentialStorage";
import { SshHostKeyPrompt } from "@/components/SshHostKeyPrompt/SshHostKeyPrompt";
import { SshKeyboardInteractivePrompt } from "@/components/SshKeyboardInteractivePrompt/SshKeyboardInteractivePrompt";
import { LocalProcessAuthDialog } from "@/components/WorkflowSidebar/LocalProcessAuthDialog";
import { RunReplaceDialog } from "./components/Automations/RunReplaceDialog";
import { WorkflowParamPromptDialog } from "@/components/WorkflowSidebar/WorkflowParamPromptDialog";
import { ScheduleEditorHost } from "@/components/Schedules";
import { RecordingHost } from "@/components/Recording";
import { WorkspaceUpdateHost } from "@/components/WorkspaceSidebar/WorkspaceUpdateHost";
import { AutomationEditorHost } from "@/components/AutomationEditor";
import { CustomizeLayoutDialog } from "@/components/Settings/CustomizeLayoutDialog";
import {
  ExportDialog,
  ImportDialog,
  MobaxtermImportHost,
  PuttyImportHost,
} from "@/components/ExportImport";
import { UnlockDialog } from "@/components/UnlockDialog";
import { SpawnPicker } from "@/components/Spawn";
import { RestoredOffHost } from "@/components/RestoredOff/RestoredOffHost";
import { RestoreSafetyNoticeHost } from "@/components/RestoreSafety/RestoreSafetyNoticeHost";
import { RecoveryDialog } from "@/components/Settings/RecoveryDialog";
import { ShortcutsOverlay } from "@/components/KeyboardShortcuts/ShortcutsOverlay";
import { CommandPalette } from "@/components/CommandPalette/CommandPalette";
import { OverlayViewPanel } from "@/components/Settings/OverlayViewPanel";
import { LargePasteDialog } from "@/components/Terminal/LargePasteDialog";
import { TerminalLinkConfirmDialog } from "@/components/Terminal/TerminalLinkConfirmDialog";
import { TerminalHoverTooltip } from "@/components/Terminal/TerminalHoverTooltip";
import { CommandMarkMenu } from "@/components/Terminal/CommandMarkMenu";
import { SerialBaudRateDialog } from "@/components/Terminal/SerialBaudRateDialog";
import { OpenSavedFileDialog } from "@/components/Terminal/OpenSavedFileDialog";
import { ConfirmCloseTabDialog } from "@/components/Terminal/ConfirmCloseTabDialog";
import { ConfirmSessionCloseDialog } from "@/components/Terminal/ConfirmSessionCloseDialog";
import { ConfirmWorkspaceLaunchDialog } from "@/components/WorkspaceSidebar/ConfirmWorkspaceLaunchDialog";
import { ConfirmDetachTabDialog } from "@/components/Terminal/ConfirmDetachTabDialog";
import { CloseWindowDecisionDialog } from "@/components/Terminal/CloseWindowDecisionDialog";
import { SessionRestoreDialog } from "@/components/SessionRestoreDialog";
import { UpdateNotification } from "@/components/UpdateNotification/UpdateNotification";
import { XServerConnectConsent } from "@/components/OpenConnections/XServerConnectConsent";
import { PluginDenialToasts } from "@/components/Plugins/PluginDenialToasts";
import {
  Announcer,
  ErrorBoundary,
  ResizeHandle,
  ToastProvider,
  TooltipProvider,
} from "@/components/ui";
import { DialogLayerErrorBoundary, renderRootCrash } from "@/components/CrashScreens";
import { NotificationHistory } from "@/components/ui/Toast/NotificationHistory";
import { installSessionAnnouncements } from "@/store/statusAnnouncements";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { useFocusRecovery } from "@/hooks/useFocusRecovery";
import { useTransferEvents } from "@/hooks/useTransferEvents";
import { useSessionOwnershipSuperseded } from "@/hooks/useSessionOwnershipSuperseded";
import { useInterruptedFolderPastes } from "@/hooks/useInterruptedFolderPastes";
import { subscribeGuarded, useTauriListener } from "@/hooks/useTauriListener";
import { usePluginEvents } from "@/hooks/usePluginEvents";
import { useScheduledRuns } from "@/hooks/useScheduledRuns";
import { usePluginUpdateSchedule } from "@/hooks/usePluginUpdateSchedule";
import { useCredentialStoreEvents } from "@/hooks/useCredentialStoreEvents";
import { useAgentUpdateEvents } from "@/hooks/useAgentUpdateEvents";
import { useAgentSetupProgressEvents } from "@/hooks/useAgentSetupProgressEvents";
import { useAgentUpdatePendingEvents } from "@/hooks/useAgentUpdatePendingEvents";
import { useSpawnChoiceHandler, useSpawnRequests } from "@/hooks/useSpawnRequests";
import { useHttpMonitorNotifications } from "@/hooks/useHttpMonitorNotifications";
import { useHostMonitorNotifications } from "@/hooks/useHostMonitorNotifications";
import { useWebviewZoom } from "@/hooks/useWebviewZoom";
import { useAccessibilityPreferences } from "@/hooks/useAccessibilityPreferences";
import { useReportWindowTabCount } from "@/hooks/useReportWindowTabCount";
import { useAppQuitRequests } from "@/hooks/useAppQuitRequests";
import { useWindowChrome } from "@/hooks/useWindowChrome";
import { useSidebarResize } from "@/hooks/useSidebarResize";
import { useAppStore } from "@/store/appStore";
import { currentSettingsView } from "@/store/settingsBridge";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useAutoLockMinutes } from "@/hooks/useAutoLockMinutes";
import { getCliWorkspace } from "@/services/workspaceApi";
import { CLI_WORKSPACE_REQUESTED_EVENT, launchWorkspaceByName } from "@/utils/cliWorkspace";
import { resolveRestoreMode } from "@/utils/restoreMode";
import { runStartupRestore } from "@/store/startupRestoreRun";
import { destroyWindowSafely } from "@/utils/destroyWindow";
import { MAIN_WINDOW_LABEL } from "@/types/window";
import { isSessionSaver, listWindows } from "@/services/api";
import { createSessionSaverRole } from "@/utils/sessionSaverRole";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import "./App.css";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { flushDebouncedWrites } from "@/utils/debouncedWrites";
import { flushPendingDeletes } from "@/utils/undoableDelete";
import { clock } from "@/utils/clock";
import { AppHeading } from "@/components/AppHeading";
import {
  SHOW_TAB_EVENT,
  handleShowTabRequest,
  openEditorFile,
  type ShowTabRequest,
} from "@/utils/showTabInWindow";

function App() {
  useKeyboardShortcuts();
  useFocusRecovery();
  useTransferEvents();
  useSessionOwnershipSuperseded();
  useInterruptedFolderPastes();
  usePluginEvents();
  useScheduledRuns();
  usePluginUpdateSchedule();
  useCredentialStoreEvents();
  useAgentUpdateEvents();
  useAgentSetupProgressEvents();
  useAgentUpdatePendingEvents();
  useSpawnRequests();
  useHttpMonitorNotifications();
  useHostMonitorNotifications();
  useWebviewZoom();
  useReportWindowTabCount();
  // Cmd+Q / menu Quit asks the same detach-vs-terminate question as a window
  // close before the app exits (#4296).
  useAppQuitRequests();
  // Windows/Linux: themed title bar and a per-window title (#7187).
  useWindowChrome();
  const loadFromBackend = useAppStore((s) => s.loadFromBackend);
  const checkForUpdates = useAppStore((s) => s.checkForUpdates);
  const settings = useProjectedSettings();
  useAccessibilityPreferences(settings);
  const layoutConfig = useAppStore((s) => s.layoutConfig);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  // In a window too narrow for the sidebar beside the terminal, it opens as a
  // drawer over the terminal instead (#8770).
  const { sidebarWidth, handleProps, isResizing, narrow } = useSidebarResize(
    layoutConfig.sidebarPosition
  );
  const unlockDialogOpen = useAppStore((s) => s.unlockDialogOpen);
  const setUnlockDialogOpen = useAppStore((s) => s.setUnlockDialogOpen);
  const unlockConnectFallback = useAppStore((s) => s.unlockConnectFallback);
  const unlockWaiters = useAppStore((s) => s.unlockWaiters);
  const credentialLockReason = useAppStore((s) => s.credentialLockReason);
  const autoLockMinutes = useAutoLockMinutes();
  const skipUnlock = useAppStore((s) => s.skipUnlock);
  const spawnPickerVisible = useAppStore((s) => s.spawnPickerVisible);
  const spawnPickerRequest = useAppStore((s) => s.spawnPickerRequest);
  const hideSpawnPicker = useAppStore((s) => s.hideSpawnPicker);
  const platformDefaultShell = useAppStore((s) => s.defaultShell);
  const handleSpawnChoice = useSpawnChoiceHandler();
  const recoveryWarnings = useAppStore((s) => s.recoveryWarnings);
  const recoveryDialogOpen = useAppStore((s) => s.recoveryDialogOpen);
  const setRecoveryDialogOpen = useAppStore((s) => s.setRecoveryDialogOpen);
  const shortcutsOverlayOpen = useAppStore((s) => s.shortcutsOverlayOpen);
  const setShortcutsOverlayOpen = useAppStore((s) => s.setShortcutsOverlayOpen);
  const largePasteDialog = useAppStore((s) => s.largePasteDialog);
  const closeLargePasteDialog = useAppStore((s) => s.closeLargePasteDialog);
  const openSavedFileDialog = useAppStore((s) => s.openSavedFileDialog);
  const closeOpenSavedFileDialog = useAppStore((s) => s.closeOpenSavedFileDialog);
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);

  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let unlistenLayoutChanged: (() => void) | null = null;
    // Disposed guard: the restore below is long and async; a cleanup
    // that runs first must not leave a store subscription or listener behind.
    let disposed = false;

    // Post-#2562 the rich layout is composed from these raw inputs; the panel tree
    // changes iff one of them changes ref (structure → `layoutView`, tab content
    // like title/session → `tabContent`, directional nav → `layoutSplitMarks`).
    type StoreState = ReturnType<typeof useAppStore.getState>;
    const layoutChanged = (state: StoreState, prevState: StoreState): boolean =>
      state.layoutView !== prevState.layoutView ||
      state.tabContent !== prevState.tabContent ||
      state.layoutSplitMarks !== prevState.layoutSplitMarks ||
      // Tab colors are saved with the layout (#7057).
      state.tabColors !== prevState.tabColors;

    // The window that saves the last session (#7303): the main window while it
    // exists, otherwise the oldest surviving window — the backend elects it, so
    // a Dock-reopened window or one outliving the main window still saves.
    const isMainWindow = getCurrentWindow().label === MAIN_WINDOW_LABEL;
    const saverRole = createSessionSaverRole({
      resolve: isSessionSaver,
      fallback: isMainWindow,
      onGained: () => {
        frontendLog("multi_window", "this window now saves the last session (#7303)");
        // The stored session stays until this window has real tabs to replace
        // it: taking the role over with an empty layout must not clear it.
        useAppStore.setState({ lastSessionHeld: true });
        useAppStore.getState().scheduleLastSessionSave();
      },
      onError: (err) =>
        frontendLog("multi_window", `session saver lookup failed: ${errorMessage(err)}`),
    });

    // Persist the open tabs/layout whenever the panel tree changes, so the
    // session can be restored after a reload or restart. The saving window
    // writes the aggregated document of every open window (#1925); any other
    // window reports its layout slice to the backend aggregation authority,
    // which nudges the saver. Attached only after the initial restore/hydrate
    // so restoring does not immediately re-save.
    const enableLayoutPersistence = () => {
      if (disposed) return;
      unsubscribe = useAppStore.subscribe((state, prevState) => {
        if (!layoutChanged(state, prevState)) return;
        if (saverRole.isSaver()) state.scheduleLastSessionSave();
        // Every window reports its slice, the saver too, so another window's
        // palette lists this window's tabs (#8683). The saver's report never
        // nudges a save.
        state.scheduleWindowLayoutReport();
      });
      // Multi-window (#1925): another window reporting a layout change (or a
      // window moving, resizing or closing) nudges the saver here so the
      // aggregated session is re-persisted with that window's latest slice.
      const unlistenLayout = subscribeGuarded(
        () =>
          listen<void>("window-layout-changed", () => {
            if (saverRole.isSaver()) useAppStore.getState().scheduleLastSessionSave();
          }),
        "app",
        '"window-layout-changed"'
      );
      // The window set changed: the saver may be gone, so ask again (#7303).
      const unlistenWindows = subscribeGuarded(
        () =>
          listen<void>("windows-changed", () => {
            void saverRole.refresh();
          }),
        "app",
        '"windows-changed" (session saver)'
      );
      unlistenLayoutChanged = () => {
        unlistenLayout();
        unlistenWindows();
      };
    };

    (async () => {
      await loadFromBackend();

      // Secondary windows (#1900) never restore the main window's last session.
      // A restore-spawned window (#1925) first hydrates the tab groups it was
      // seeded with, then drains any live hand-offs; it reports its layout slice
      // so the main window's save includes it. Live moves to an already-open
      // window arrive via the `window-handoff` listener below.
      if (!isMainWindow) {
        await useAppStore.getState().receivePendingWindowRestore();
        await useAppStore.getState().receivePendingHandoffs();
        // A window that boots as the saver (the macOS Dock reopen, #7303) starts
        // empty: the stored session stays until it has real tabs to replace it.
        await saverRole.refresh();
        if (saverRole.isSaver()) useAppStore.setState({ lastSessionHeld: true });
        enableLayoutPersistence();
        // Report the current slice once now (#1925): the subscription above only
        // fires on a *later* change, so without this the window's initial layout —
        // a restored/handed-off tree, or the empty-window state — would be missing
        // from the aggregation authority and dropped from the saved session.
        void useAppStore.getState().reportOwnWindowLayout();
        return;
      }

      // A workspace launched from the CLI takes precedence over the last session.
      let handledByCli = false;
      try {
        const cliWorkspaceName = await getCliWorkspace();
        if (cliWorkspaceName) {
          handledByCli = await launchWorkspaceByName(cliWorkspaceName);
        }
      } catch (err) {
        // CLI plugin not available (e.g., browser dev mode) — fall back to the last session.
        frontendLog("app", `CLI workspace lookup unavailable: ${errorMessage(err)}`);
      }

      // Apply the restore mode and record what it did with the tabs (#8573).
      await runStartupRestore(await resolveRestoreMode(currentSettingsView()), handledByCli);

      // Always observe layout changes; saveLastSession itself honors the current
      // setting, so toggling it at runtime takes effect without a restart.
      enableLayoutPersistence();
      // Report the restored slice once, for the other windows' palettes (#8683).
      void useAppStore.getState().reportOwnWindowLayout();
    })();

    return () => {
      disposed = true;
      if (unsubscribe) unsubscribe();
      if (unlistenLayoutChanged) unlistenLayoutChanged();
    };
  }, [loadFromBackend]);

  // Reload connections whenever this window regains focus so that changes made
  // in a parallel instance (add, delete, rename) are immediately visible here.
  // Uses the versioned reload guard so a stale focus reload cannot override a
  // more recent mutation's correction.
  useEffect(
    () =>
      subscribeGuarded(
        () =>
          getCurrentWindow().onFocusChanged(({ payload: focused }) => {
            if (focused) {
              useAppStore.getState().reloadConnectionsFromBackend();
            }
          }),
        "app",
        "window focus changes"
      ),
    []
  );

  // Reload connections when another running instance modifies connections.json.
  // The backend polls the file's mtime every second and emits this event on change.
  useTauriListener<void>(
    "connections-changed",
    () => useAppStore.getState().reloadConnectionsFromBackend(),
    "app"
  );

  // Per-workspace settings: follow the backend's active workspace so a
  // workspace switch (from any window) applies its theme / font overrides live.
  useEffect(() => subscribeGuarded(initActiveWorkspaceSync, "app", "active workspace changes"), []);

  // A second launch with `--workspace` / `--workspace-file` is forwarded to this
  // running instance (#3101); launch it as if it had been passed at startup. Only
  // the main window acts, so a multi-window app opens it once.
  useEffect(() => {
    if (getCurrentWindow().label !== MAIN_WINDOW_LABEL) return;
    return subscribeGuarded(
      () =>
        listen<string>(CLI_WORKSPACE_REQUESTED_EVENT, (event) => {
          // Confirm first if the launch would end live sessions.
          void launchWorkspaceByName(event.payload, { reload: true, confirmIfLive: true });
        }),
      "app",
      "CLI workspace requests"
    );
  }, []);

  // Multi-window (#1900): a tab moved into an already-open window arrives as a
  // queued hand-off plus a global `window-handoff` nudge. Every window drains
  // its own queue; only the targeted window has a record, so the rest no-op.
  useTauriListener<void>(
    "window-handoff",
    () => void useAppStore.getState().receivePendingHandoffs(),
    "app"
  );

  // Multi-window (#8683): another window's palette or Open Connections chip
  // asks the window holding a tab to show it. Only the named window acts.
  useTauriListener<ShowTabRequest>(SHOW_TAB_EVENT, handleShowTabRequest, "app");

  // Multi-window (#1903): intercept this window's close so live sessions are not
  // silently killed. `prepareWindowClose` decides: an empty or all-persistent
  // window closes straight away (persistent sessions detach, with a toast),
  // while a window that would lose a non-persistent session or an unsaved
  // editor raises the close decision dialog, which destroys the
  // window itself once the user resolves it. The backend applies the per-OS quit policy when the
  // window is actually destroyed.
  useEffect(() => {
    const win = getCurrentWindow();
    const onCloseRequested = async (event: { preventDefault: () => void }) => {
      event.preventDefault();
      // Commit deletes still inside their undo window so closing never loses them (#5158).
      await flushPendingDeletes();
      // The last change of the layout or the session, still waiting (#6094).
      await flushDebouncedWrites();
      let others: Awaited<ReturnType<typeof listWindows>> = [];
      try {
        others = (await listWindows()).filter((w) => w.label !== win.label);
      } catch (err) {
        // Window listing unavailable (e.g. browser dev mode) — fall back to the
        // no-other-windows case, which still classifies and prompts correctly.
        frontendLog("app", `window listing on close unavailable: ${errorMessage(err)}`);
      }
      const decision = await useAppStore.getState().prepareWindowClose(others);
      if (decision === "proceed") {
        // Hide, let an in-flight frame land, then destroy: a bare destroy can
        // race WebKit's layer-tree commit and crash the app on macOS (#6368).
        await destroyWindowSafely(win);
      }
      // "prompt": the decision dialog is up and will destroy the window on
      // resolve — do nothing here.
    };
    return subscribeGuarded(
      () => win.onCloseRequested(onCloseRequested),
      "app",
      "window close requests"
    );
  }, []);

  // Schedule update check: 5-second delay on startup, then every 24 hours.
  useEffect(() => {
    if (!settings.updates?.autoCheck && settings.updates?.autoCheck !== undefined) return;
    const STARTUP_DELAY_MS = 5000;
    const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
    const startupTimer = clock.setTimeout(() => checkForUpdates(false), STARTUP_DELAY_MS);
    const periodicTimer = clock.setInterval(() => checkForUpdates(false), CHECK_INTERVAL_MS);
    return () => {
      clock.clearTimeout(startupTimer);
      clock.clearInterval(periodicTimer);
    };
    // Run-once on mount: schedules the initial + periodic update checks. The
    // `settings.updates.autoCheck` snapshot and `checkForUpdates` identity are
    // intentionally omitted so the timers are never torn down and rescheduled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Speak background-tab session ends through the app-level announcer (#6595).
  useEffect(() => {
    installSessionAnnouncements();
  }, []);

  // Suppress the browser's default context menu globally so only custom
  // Radix UI context menus appear on right-click.
  useEffect(() => {
    const suppress = (e: MouseEvent) => e.preventDefault();
    window.addEventListener("contextmenu", suppress);
    return () => window.removeEventListener("contextmenu", suppress);
  }, []);

  return (
    <ErrorBoundary fallback={renderRootCrash}>
      <TooltipProvider>
        <div className="app">
          <AppHeading />
          {layoutConfig.activityBarPosition === "top" && <ActivityBar horizontal />}
          <div className={`app__main app__main--ab-${layoutConfig.activityBarPosition}`}>
            {layoutConfig.activityBarPosition === "left" && <ActivityBar />}
            {layoutConfig.sidebarPosition === "left" && layoutConfig.sidebarVisible && narrow && (
              <SidebarDrawer side="left" width={sidebarWidth} />
            )}
            {layoutConfig.sidebarPosition === "left" && layoutConfig.sidebarVisible && !narrow && (
              <>
                <Sidebar width={sidebarWidth} />
                {!sidebarCollapsed && (
                  <ResizeHandle
                    handleProps={handleProps}
                    isResizing={isResizing}
                    doubleClick="reset"
                    side="right"
                    data-testid="sidebar-resize-handle"
                  />
                )}
              </>
            )}
            <TerminalView />
            {layoutConfig.sidebarPosition === "right" && layoutConfig.sidebarVisible && narrow && (
              <SidebarDrawer side="right" width={sidebarWidth} />
            )}
            {layoutConfig.sidebarPosition === "right" && layoutConfig.sidebarVisible && !narrow && (
              <>
                {!sidebarCollapsed && (
                  <ResizeHandle
                    handleProps={handleProps}
                    isResizing={isResizing}
                    doubleClick="reset"
                    side="left"
                    data-testid="sidebar-resize-handle"
                  />
                )}
                <Sidebar width={sidebarWidth} />
              </>
            )}
            {layoutConfig.activityBarPosition === "right" && <ActivityBar />}
          </div>
          <BottomBannerRegion>
            <CrashReportNotice />
            <AgentCrashReportNotice />
          </BottomBannerRegion>
          <FileManagerOffer />
          <TransferQueue />
          {layoutConfig.statusBarVisible && <StatusBar />}
          {/* A crashing dialog stays in the dialog layer; panels keep running (#7018). */}
          <DialogLayerErrorBoundary>
            <PasswordPrompt />
            <CredentialStorageChooser />
            <SshHostKeyPrompt />
            <SshKeyboardInteractivePrompt />
            <LocalProcessAuthDialog />
            <RunReplaceDialog />
            <SerialBaudRateDialog />
            <WorkflowParamPromptDialog />
            <AutomationEditorHost />
            <RecordingHost />
            <WorkspaceUpdateHost />
            <ScheduleEditorHost />
            <CustomizeLayoutDialog />
            <ExportDialog />
            <ImportDialog />
            <MobaxtermImportHost />
            <PuttyImportHost />
            <CrashReportViewer />
            <UnlockDialog
              open={unlockDialogOpen}
              onOpenChange={setUnlockDialogOpen}
              connectFallback={unlockConnectFallback}
              onConnectWithoutSaved={skipUnlock}
              waiting={unlockWaiters}
              lockReason={credentialLockReason}
              autoLockMinutes={autoLockMinutes}
            />
            <SpawnPicker
              open={spawnPickerVisible}
              location={spawnPickerRequest?.location}
              defaultNewWindow={spawnPickerRequest?.new_window ?? false}
              defaultShell={settings.defaultShell}
              platformDefaultShell={platformDefaultShell}
              onConfirm={(choice) => {
                const request = spawnPickerRequest;
                hideSpawnPicker();
                if (request) void handleSpawnChoice(request, choice);
              }}
              onCancel={hideSpawnPicker}
            />
            <RecoveryDialog
              open={recoveryDialogOpen}
              onOpenChange={setRecoveryDialogOpen}
              warnings={recoveryWarnings}
            />
            <RestoredOffHost />
            <RestoreSafetyNoticeHost />
            <ShortcutsOverlay open={shortcutsOverlayOpen} onOpenChange={setShortcutsOverlayOpen} />
            <CommandPalette />
            <OverlayViewPanel />
            <LargePasteDialog
              open={largePasteDialog.open}
              charCount={largePasteDialog.charCount}
              broadcastTargetCount={largePasteDialog.broadcastTargetCount}
              details={largePasteDialog.details}
              onConfirm={() => {
                largePasteDialog.onConfirm?.();
                closeLargePasteDialog();
              }}
              onConfirmOneLine={
                largePasteDialog.onConfirmOneLine
                  ? () => {
                      largePasteDialog.onConfirmOneLine?.();
                      closeLargePasteDialog();
                    }
                  : undefined
              }
              onConfirmWithoutControlChars={
                largePasteDialog.onConfirmWithoutControlChars
                  ? () => {
                      largePasteDialog.onConfirmWithoutControlChars?.();
                      closeLargePasteDialog();
                    }
                  : undefined
              }
              onDisableMultiLineWarning={() =>
                updateSettingsWith((s) => ({ ...s, warnMultiLinePaste: false }))
              }
              onCancel={() => {
                largePasteDialog.onCancel?.();
                closeLargePasteDialog();
              }}
            />
            <TerminalLinkConfirmDialog />
            <TerminalHoverTooltip />
            <CommandMarkMenu />
            <OpenSavedFileDialog
              open={openSavedFileDialog.open}
              filePath={openSavedFileDialog.filePath}
              askAgain={settings.askOpenSavedFileInTab ?? true}
              onAskAgainChange={(askAgain) =>
                updateSettingsWith((s) => ({ ...s, askOpenSavedFileInTab: askAgain }))
              }
              onOpen={() => {
                void openEditorFile(openSavedFileDialog.filePath, false);
                closeOpenSavedFileDialog();
              }}
              onCancel={closeOpenSavedFileDialog}
            />
            <UpdateNotification />
            <PluginDenialToasts />
            <ConfirmCloseTabDialog />
            <ConfirmSessionCloseDialog />
            <ConfirmWorkspaceLaunchDialog />
            <ConfirmDetachTabDialog />
            <CloseWindowDecisionDialog />
            <SessionRestoreDialog />
            <XServerConnectConsent />
          </DialogLayerErrorBoundary>
          {/* Outside the dialog layer, so a crash screen can still open them. */}
          <DiagnosticsExportDialog />
          <ReportProblemDialog />
          <ToastProvider />
          <NotificationHistory />
          <Announcer />
        </div>
      </TooltipProvider>
    </ErrorBoundary>
  );
}

export default App;
