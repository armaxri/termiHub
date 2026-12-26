import { getDefaultBindings, getActionAccelerator } from "@/services/keybindings";
import { useAppStore } from "@/store/appStore";
import { toggleSidebarFocused } from "@/services/sidebarFocus";
import { splitActivePanel } from "@/services/panelFocus";
import { CONTEXT_COMMANDS, ContextCommand } from "@/services/contextCommands";
import type { LucideIcon } from "lucide-react";
import { buildAppCommands } from "@/services/appCommands";
import { commandIcon } from "@/services/commandIcons";
import { getActivePanelId, getLayoutRenderTree } from "@/store/layoutSelectors";
import {
  canSplitRenderedPanel,
  splitRefusalReason,
  type SplitDirection,
} from "@/utils/panelSplitFit";

/**
 * A runnable application command surfaced in the command palette (#1484, #1527).
 *
 * Commands are sourced from the existing keybinding actions
 * ({@link getDefaultBindings}) so their label and accelerator have a single
 * source of truth — the palette never duplicates accelerator strings.
 */
export interface PaletteCommand {
  /** The keybinding action id (e.g. `"new-terminal"`). */
  id: string;
  /** Human-readable label from the action's binding. */
  label: string;
  /** Effective accelerator string (user override or platform default), or null. */
  accelerator: string | null;
  /**
   * Whether the command can run against the current context. Store-only
   * commands are always available; context-bound commands (focus-panel, tab
   * close/next/prev, terminal find/clear) are unavailable when there is no
   * applicable target, and the palette disables them with a clear affordance.
   */
  available: boolean;
  /** Why it is unavailable, shown on its row (#6478); unset when it is available. */
  unavailableReason?: string;
  /** The command's own glyph in the palette row (#6158). */
  icon: LucideIcon;
  /** What else the palette finds it by (#7089); never shown. */
  aliases?: readonly string[];
  /** It opens the browser: its row draws the shared external mark (#9137). */
  opensExternal?: boolean;
  /** Execute the command. */
  run: () => void;
}

/**
 * Store-only runners: actions that operate purely on global store state and are
 * always available. Context-bound actions (which need live panel/terminal
 * resolution) live in {@link CONTEXT_COMMANDS} instead, so the palette and the
 * keyboard handler share one implementation and one availability check.
 */
const STORE_RUNNERS: Record<string, () => void> = {
  "toggle-sidebar": toggleSidebarFocused,
  "open-settings": () => useAppStore.getState().openSettingsTab(),
  "show-shortcuts": () => useAppStore.getState().setShortcutsOverlayOpen(true),
  "new-terminal": () => {
    useAppStore.getState().addLocalShellTab();
  },
  "new-window": () => {
    void useAppStore.getState().openNewWindow();
  },
  "zoom-panel": () => useAppStore.getState().toggleZoomActiveTab(),
  "zoom-in": () => useAppStore.getState().zoomIn(),
  "zoom-out": () => useAppStore.getState().zoomOut(),
  "zoom-reset": () => useAppStore.getState().zoomReset(),
  "new-tab-group": () => {
    useAppStore.getState().addTabGroup();
  },
  "toggle-macro-recording": () => useAppStore.getState().toggleRecording(),
};

/**
 * Split right / Split down: off while the active panel is too small to split
 * that way, with the reason on the palette row (#9034).
 */
function splitRunner(direction: SplitDirection): ContextCommand {
  return {
    run: () => splitActivePanel(direction),
    isAvailable: () => {
      const panelId = getActivePanelId();
      return !panelId || canSplitRenderedPanel(getLayoutRenderTree(), panelId, direction);
    },
    unavailableReason: splitRefusalReason(direction),
  };
}

const SPLIT_RUNNERS: Record<string, ContextCommand> = {
  "split-right": splitRunner("horizontal"),
  "split-down": splitRunner("vertical"),
};

/**
 * Resolve the runner for a keybinding action, or `undefined` when the action is
 * not surfaced in the palette. Store-only runners are wrapped so every runner
 * exposes the same `{ run, isAvailable? }` shape.
 */
function getRunner(action: string): ContextCommand | undefined {
  if (action in CONTEXT_COMMANDS) return CONTEXT_COMMANDS[action];
  if (action in SPLIT_RUNNERS) return SPLIT_RUNNERS[action];
  if (action in STORE_RUNNERS) return { run: STORE_RUNNERS[action], isAvailable: () => true };
  return undefined;
}

/**
 * Build the list of runnable commands for the command palette, in the order
 * their bindings are declared, then the ones without a binding
 * ({@link buildAppCommands}). Labels and accelerators come from the keybinding
 * service so the palette stays in sync with the shortcuts overlay and any user
 * overrides. Availability is resolved against live context at call time, so
 * callers rebuild whenever the focused panel/terminal changes.
 */
export function buildCommands(): PaletteCommand[] {
  const commands: PaletteCommand[] = [];
  for (const binding of getDefaultBindings()) {
    const runner = getRunner(binding.action);
    if (!runner || runner.isShown?.() === false) continue;
    const available = runner.isAvailable();
    commands.push({
      id: binding.action,
      // One name for an action with two keys (#6478).
      label: binding.displayLabel ?? binding.label,
      accelerator: getActionAccelerator(binding.action),
      available,
      unavailableReason: available ? undefined : runner.unavailableReason,
      icon: commandIcon(binding.action),
      // Its old names still find it (#8735).
      ...(binding.formerLabels ? { aliases: binding.formerLabels } : {}),
      run: runner.run,
    });
  }
  // What the gear menu and the activity bar reach without a key binding (#6158).
  for (const command of buildAppCommands()) {
    commands.push({ ...command, accelerator: null, available: true });
  }
  return commands;
}
