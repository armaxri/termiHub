import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { handleCommand, setMonitors, setSessions, setTransfers } from "./mockBackend";

mockWindows("main");
mockIPC((cmd, args) => handleCommand(cmd, args as Record<string, unknown> | undefined), {
  shouldMockEvents: true,
});
await import("../../../app/src/main.tsx");

// Expose the app store to the Playwright spec so it can open surfaces (a sidebar,
// Settings, a dialog) directly instead of replaying fragile click paths. Imported
// after main.tsx so it is the same module instance the app uses.
const { useAppStore } = await import("../../../app/src/store/appStore");
// `emit` feeds mocked backend events (terminal output) to the app's listeners;
// `applyTheme` switches the theme without a settings round trip (#4949).
const { emit } = await import("@tauri-apps/api/event");
const { applyTheme } = await import("../../../app/src/themes/engine");
// `rememberSerialDevices` seeds the devices seen earlier in the session, so a
// "port not found" screen can show the same device first (#6932).
const { rememberSerialDevices } = await import("../../../app/src/utils/serialPorts");
// `pluginUpdates` seeds the plugin update check's results (#6901), so a spec can
// show the Plugins badge and chip without a network check.
const { usePluginUpdateStore } = await import("../../../app/src/plugins/pluginUpdateStore");
// `flushWrites` writes the debounced writes that wait (the layout after a
// sidebar switch), so a spec can start counting IPC after they are done.
const { flushDebouncedWrites } = await import("../../../app/src/utils/debouncedWrites");
// `markRowSaved` marks a list's row as just saved from its editor (#8029), so a
// spec can show the shared just-saved mark without replaying an editor.
const { markRowSaved } = await import("../../../app/src/store/savedRows");
// `startupRestore` seeds what startup did with the tabs from last time (#8573),
// so a spec can show the crash notice's tabs line for each restore mode.
const { useStartupRestoreStore } = await import("../../../app/src/utils/startupRestore");
// `hoverTerminalLink` marks a link as under the pointer in a terminal tab
// (#8978), so a spec can open the terminal menu on a file path without
// printing and hovering one.
const { rememberHoveredTerminalLink } =
  await import("../../../app/src/components/Terminal/terminalLinks");
// `endSession` ends a terminal tab's mocked session the way the backend does
// (#9140): a `terminal-exit` event for the session the tab is bound to, through
// the same mocked event dispatch as `emit`. The terminal then drops its session,
// so its input pauses (#9117).
const { TAURI_EVENT } = await import("../../../app/src/services/eventNames");
async function endSession(
  tabId: string,
  exit: { code?: number | null; endCause?: string | null } = {}
): Promise<void> {
  const content = useAppStore.getState().tabContent[tabId] as { sessionId?: string | null };
  const sessionId = content?.sessionId;
  if (!sessionId) throw new Error(`endSession: tab ${tabId} has no session`);
  await emit(TAURI_EVENT.terminalExit, {
    session_id: sessionId,
    exit_code: exit.code ?? null,
    end_cause: exit.endCause ?? null,
  });
}
(window as unknown as { __visual: unknown }).__visual = {
  store: useAppStore,
  pluginUpdates: usePluginUpdateStore,
  emit,
  endSession,
  applyTheme,
  rememberSerialDevices,
  flushWrites: flushDebouncedWrites,
  setSessions,
  setMonitors,
  setTransfers,
  markRowSaved,
  startupRestore: useStartupRestoreStore,
  hoverTerminalLink: rememberHoveredTerminalLink,
};
