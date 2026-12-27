import { useEffect } from "react";
import { useAppStore, getActiveTab } from "@/store/appStore";
import { currentSettingsView } from "@/store/settingsBridge";
import {
  processKeyEvent,
  onChordStateChange,
  cancelChord,
  eventMatchesSingleBinding,
  isShellReservedKey,
  isEventFromTerminal,
  firesOnlyInItsOwnView,
  getActionScope,
} from "@/services/keybindings";
import { CONTEXT_COMMANDS } from "@/services/contextCommands";
import { PALETTE_COMMAND_RUNNERS } from "@/services/commands";
import { handleEditorShortcut } from "@/services/editorCommands";
import { handleRemoteDesktopShortcut } from "@/services/remoteDesktopCommands";
import { cycleLandmarkFocus } from "@/services/landmarkFocus";
import { toggleSidebarFocused } from "@/services/sidebarFocus";
import { splitActivePanel } from "@/services/panelFocus";
import { matchHotkeyAutomation } from "@/services/workflowTriggers";
import {
  activeContextFromTab,
  isEventFromTextInput,
  isScopeCompatible,
} from "@/utils/activeContext";

/**
 * Global keyboard shortcuts for the application.
 * Uses the KeybindingService's chord-aware processKeyEvent() for matching.
 *
 * Context-bound actions (focus-panel, tab close/next/prev, tab-group
 * close/next/prev, terminal find/clear) are executed via the shared
 * {@link CONTEXT_COMMANDS} registry so the keyboard handler and the command
 * palette run identical logic against the focused panel/terminal.
 */
export function useKeyboardShortcuts() {
  // Capture-phase interception for zoom-panel: must fire before Monaco (and other
  // editors) so they don't process the key themselves (e.g. Monaco's "Insert Line
  // Above" on Cmd/Ctrl+Shift+Enter).  We match zoom-panel's effective binding
  // directly here (not a hardcoded key, so a rebind or unbind is honoured, #5174)
  // to avoid calling processKeyEvent() in two phases for the same event. A chord
  // binding never matches here and is dispatched by the bubble handler instead.
  useEffect(() => {
    const handleZoomCapture = (e: KeyboardEvent) => {
      if (!eventMatchesSingleBinding(e, "zoom-panel")) return;
      e.preventDefault();
      e.stopPropagation();
      cancelChord();
      useAppStore.getState().toggleZoomActiveTab();
    };
    window.addEventListener("keydown", handleZoomCapture, { capture: true });
    return () => window.removeEventListener("keydown", handleZoomCapture, { capture: true });
  }, []);

  // Capture-phase interception for the file editor's actions (Save, Find,
  // Replace, Go to line, #8666): the focused editor's bindings fire before
  // Monaco sees the key, so a rebound key works there and a terminal never
  // gets these keys taken from it (they match inside an editor only).
  useEffect(() => {
    const handleEditorCapture = (e: KeyboardEvent) => {
      if (handleEditorShortcut(e)) cancelChord();
    };
    window.addEventListener("keydown", handleEditorCapture, { capture: true });
    return () => window.removeEventListener("keydown", handleEditorCapture, { capture: true });
  }, []);

  // Capture-phase interception for the remote desktop toolbar's actions
  // (#9545): a key the user bound to one runs on the active remote desktop
  // even while its canvas holds the keyboard, before the canvas forwards it.
  useEffect(() => {
    const handleRemoteDesktopCapture = (e: KeyboardEvent) => {
      if (handleRemoteDesktopShortcut(e)) cancelChord();
    };
    window.addEventListener("keydown", handleRemoteDesktopCapture, { capture: true });
    window.addEventListener("keyup", handleRemoteDesktopCapture, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleRemoteDesktopCapture, { capture: true });
      window.removeEventListener("keyup", handleRemoteDesktopCapture, { capture: true });
    };
  }, []);

  useEffect(() => {
    // Wire chord state changes to the store for StatusBar display
    onChordStateChange((pending) => {
      useAppStore.getState().setChordPending(pending);
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      // Pass-through: when the terminal pane is focused, let standard shell /
      // tmux / vim / SSH-to-remote keys reach the PTY instead of firing any
      // matching app shortcut. Users can disable this in Settings.
      const passthroughEnabled = currentSettingsView().terminalKeyPassthrough !== false;
      if (passthroughEnabled && isEventFromTerminal(e) && isShellReservedKey(e)) {
        return;
      }

      const action = processKeyEvent(e);
      if (!action) {
        // No app shortcut matched — try the automations' `hotkey` triggers
        // (#1855). One bound to this key runs on the focused terminal. Checked
        // after app shortcuts, so a user's app binding always wins.
        const { automations, runAutomation } = useAppStore.getState();
        const automationId = matchHotkeyAutomation(e, automations);
        if (automationId) {
          e.preventDefault();
          void runAutomation(automationId, { origin: "hotkey" });
        }
        return;
      }

      // chord-pending means the first key of a chord was pressed — just block it
      if (action === "chord-pending") {
        e.preventDefault();
        return;
      }

      // A focused terminal keeps keys bound to terminal-yielding actions (F6 /
      // Shift+F6, #4773): no preventDefault, so the running program gets them.
      const scope = getActionScope(action);
      if (scope === "yields-to-terminal" && isEventFromTerminal(e)) {
        return;
      }
      // The focused file browser / transfer pane (edit path, #5540) and file
      // editor (Save, Find, #8666) match their own shortcuts; elsewhere the key
      // stays with its target.
      if (firesOnlyInItsOwnView(scope)) return;

      // Context-aware routing: when an editor or input surface owns this combo,
      // step aside (no preventDefault) so the focused widget handles it. The
      // setting lets users restore the old global-first behavior. Global-scoped
      // actions short-circuit before any context/DOM lookup since they always fire.
      const delegationEnabled = currentSettingsView().editorShortcutDelegation !== false;
      if (delegationEnabled && scope !== "global") {
        const ctx = activeContextFromTab(getActiveTab(useAppStore.getState()) ?? undefined);
        if (!isScopeCompatible(scope, ctx, isEventFromTextInput(e), isEventFromTerminal(e))) {
          return;
        }
      }

      // Context-bound actions (focus-panel, tab close/next/prev, terminal
      // find/clear) run through the shared registry so palette and keyboard
      // behaviour stay identical. Availability is resolved inside run().
      if (action in CONTEXT_COMMANDS) {
        e.preventDefault();
        CONTEXT_COMMANDS[action].run();
        return;
      }

      // A palette command bound by the user (#9478): New connection…, a view,
      // a network tool, or a picker, which opens the palette on it.
      if (action in PALETTE_COMMAND_RUNNERS) {
        e.preventDefault();
        PALETTE_COMMAND_RUNNERS[action].run();
        return;
      }

      switch (action) {
        case "toggle-sidebar":
          e.preventDefault();
          toggleSidebarFocused();
          break;

        case "new-terminal":
          e.preventDefault();
          useAppStore.getState().addLocalShellTab();
          break;

        case "new-window":
          e.preventDefault();
          void useAppStore.getState().openNewWindow();
          break;

        case "show-shortcuts":
        case "show-shortcuts-outside-terminal":
          e.preventDefault();
          useAppStore.getState().setShortcutsOverlayOpen(true);
          break;

        case "open-settings":
          e.preventDefault();
          useAppStore.getState().openSettingsTab();
          break;

        case "command-palette":
          e.preventDefault();
          useAppStore.getState().setCommandPaletteOpen(true);
          break;

        case "split-right":
          e.preventDefault();
          splitActivePanel("horizontal");
          break;

        case "split-down":
          e.preventDefault();
          splitActivePanel("vertical");
          break;

        case "focus-next-region":
        case "focus-next-region-anywhere":
          e.preventDefault();
          cycleLandmarkFocus(1);
          break;

        case "focus-prev-region":
        case "focus-prev-region-anywhere":
          e.preventDefault();
          cycleLandmarkFocus(-1);
          break;

        case "zoom-panel":
          e.preventDefault();
          useAppStore.getState().toggleZoomActiveTab();
          break;

        case "zoom-in":
          e.preventDefault();
          useAppStore.getState().zoomIn();
          break;

        case "zoom-out":
          e.preventDefault();
          useAppStore.getState().zoomOut();
          break;

        case "zoom-reset":
          e.preventDefault();
          useAppStore.getState().zoomReset();
          break;

        case "new-tab-group":
          e.preventDefault();
          useAppStore.getState().addTabGroup();
          break;

        case "toggle-macro-recording":
          e.preventDefault();
          useAppStore.getState().toggleRecording();
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      cancelChord();
    };
  }, []);
}
