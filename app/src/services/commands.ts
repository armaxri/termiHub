import {
  APP_COMMAND_BINDINGS,
  PALETTE_AGENT_BINDINGS,
  getDefaultBindings,
  getActionAccelerator,
} from "@/services/keybindings";
import { useAppStore } from "@/store/appStore";
import { toggleSidebarFocused } from "@/services/sidebarFocus";
import { splitActivePanel } from "@/services/panelFocus";
import { CONTEXT_COMMANDS, ContextCommand, type CommandWayOn } from "@/services/contextCommands";
import type { LucideIcon } from "lucide-react";
import {
  appCommandAliases,
  appCommandUnavailableReason,
  buildAppCommands,
} from "@/services/appCommands";
import {
  GENERIC_UNAVAILABLE,
  PICKER_COMMANDS,
  PICKERS,
} from "@/components/CommandPalette/paletteEntry";
import { toast } from "@/components/ui/Toast";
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
  /** A known fix while it is unavailable (#10258); unset when it is available. */
  wayOn?: CommandWayOn;
  /** The command's own glyph in the palette row (#6158). */
  icon: LucideIcon;
  /** What else the palette finds it by (#7089); never shown. */
  aliases?: readonly string[];
  /** What it acts on now (#10159), its row's description: "Reopen “build”". */
  description?: string;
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

/** Run the app command `id` if the palette offers it now; else nothing. */
function runAppCommand(id: string): void {
  buildAppCommands()
    .find((command) => command.id === id)
    ?.run();
}

/**
 * An app command's runner: available exactly while the palette offers the
 * command (#9653), with the reason it is not offered otherwise.
 */
function appCommandRunner(action: string): ContextCommand {
  return {
    isAvailable: () => appCommandUnavailableReason(action) === null,
    run: () => runAppCommand(action),
    get unavailableReason() {
      return appCommandUnavailableReason(action) ?? undefined;
    },
  };
}

/** New remote agent… (#9777): opens the editor, as its palette row does. */
const newRemoteAgentRunner: ContextCommand = {
  isAvailable: () => true,
  run: () => useAppStore.getState().openConnectionEditorTab("new-remote-agent"),
};

/**
 * The runners of the palette's commands that ship without a key (#9478): the
 * app commands ({@link buildAppCommands}) and the palette's own pickers. A key
 * bound to one runs it outside the palette; a picker's opens the palette on
 * that picker, as "Go to tab…" does. The palette lists them itself, with their
 * live label and availability, so {@link buildCommands} skips them in its
 * binding loop.
 */
export const PALETTE_COMMAND_RUNNERS: Record<string, ContextCommand> = {
  ...Object.fromEntries(
    APP_COMMAND_BINDINGS.map(({ action }) => [action, appCommandRunner(action)])
  ),
  ...Object.fromEntries(PALETTE_AGENT_BINDINGS.map(({ action }) => [action, newRemoteAgentRunner])),
  ...Object.fromEntries(
    Object.entries(PICKER_COMMANDS).map(([action, picker]) => [
      action,
      {
        isAvailable: () => true,
        run: () => useAppStore.getState().openCommandPalettePicker(picker),
      },
    ])
  ),
};

/**
 * What else Settings ▸ Keyboard finds a palette command's row by (#9478): the
 * search words its palette row has. None for any other action.
 */
export function paletteCommandAliases(action: string): readonly string[] {
  if (action in PICKER_COMMANDS) {
    return PICKERS[PICKER_COMMANDS[action as keyof typeof PICKER_COMMANDS]].aliases ?? [];
  }
  return appCommandAliases(action);
}

/**
 * Resolve the runner for a keybinding action, or `undefined` when the action is
 * not surfaced in the palette. Store-only runners are wrapped so every runner
 * exposes the same `{ run, isAvailable? }` shape.
 */
function getRunner(action: string): ContextCommand | undefined {
  if (action in CONTEXT_COMMANDS) return CONTEXT_COMMANDS[action];
  if (action in SPLIT_RUNNERS) return SPLIT_RUNNERS[action];
  if (action in STORE_RUNNERS) return { run: STORE_RUNNERS[action], isAvailable: () => true };
  if (action in PALETTE_COMMAND_RUNNERS) return PALETTE_COMMAND_RUNNERS[action];
  return undefined;
}

/** Toast id of a bound key's "not available" notice: a second press replaces the first. */
export const COMMAND_UNAVAILABLE_TOAST_ID = "command-unavailable-on-key";

/**
 * What a bound key says when its command is unavailable (#9653): the command's
 * name and the palette's reason, "Leave workspace: you're not in a workspace".
 */
export function commandUnavailableNotice(label: string, reason: string): string {
  // Lowercase the reason's first word unless it is an acronym ("SSH ...").
  const lowered = /^[A-Z][a-z']/.test(reason) ? reason[0].toLowerCase() + reason.slice(1) : reason;
  return `${label}: ${lowered}`;
}

/**
 * Run the command a key is bound to (#9653), with the palette's availability
 * check: a command the palette would show as unavailable does not run, and
 * the key says why in one short notice instead of doing nothing. A command the
 * palette does not list at all stays quiet. Returns `false` when `action` has
 * no shared runner, so the caller handles it.
 */
export function runBoundCommand(action: string): boolean {
  const runner = getRunner(action);
  if (!runner) return false;
  if (runner.runsWhenUnavailableOnKey || runner.isAvailable()) {
    runner.run();
    return true;
  }
  if (runner.isShown?.() === false) return true;
  const binding = getDefaultBindings().find((b) => b.action === action);
  const label = binding ? (binding.displayLabel ?? binding.label) : action;
  const reason = runner.unavailableReason ?? GENERIC_UNAVAILABLE;
  // toast-policy: explains-outcome — a bound key did nothing; this says why
  toast.info(commandUnavailableNotice(label, reason), { id: COMMAND_UNAVAILABLE_TOAST_ID });
  return true;
}

/**
 * Build the list of runnable commands for the command palette, in the order
 * their bindings are declared, then the app commands ({@link buildAppCommands}). Labels and accelerators come from the keybinding
 * service so the palette stays in sync with the shortcuts overlay and any user
 * overrides. Availability is resolved against live context at call time, so
 * callers rebuild whenever the focused panel/terminal changes.
 */
export function buildCommands(): PaletteCommand[] {
  const commands: PaletteCommand[] = [];
  for (const binding of getDefaultBindings()) {
    // Listed below, or by the palette's own rows, with their live labels (#9478).
    if (binding.action in PALETTE_COMMAND_RUNNERS) continue;
    const runner = getRunner(binding.action);
    if (!runner || runner.isShown?.() === false) continue;
    const available = runner.isAvailable();
    // A getter may resolve it from the live context: read it once.
    const wayOn = available ? undefined : runner.wayOn;
    commands.push({
      id: binding.action,
      // One name for an action with two keys (#6478).
      label: binding.displayLabel ?? binding.label,
      accelerator: getActionAccelerator(binding.action),
      available,
      unavailableReason: available ? undefined : runner.unavailableReason,
      ...(wayOn ? { wayOn } : {}),
      icon: commandIcon(binding.action),
      // Its old names still find it (#8735).
      ...(binding.formerLabels ? { aliases: binding.formerLabels } : {}),
      ...(runner.description ? { description: runner.description } : {}),
      run: runner.run,
    });
  }
  // What the gear menu and the activity bar reach (#6158), with the key a
  // user bound to it (#9478).
  for (const command of buildAppCommands()) {
    commands.push({ ...command, accelerator: getActionAccelerator(command.id), available: true });
  }
  return commands;
}
