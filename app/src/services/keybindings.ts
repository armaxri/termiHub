import { t } from "@/i18n/catalog";
import {
  KeyCombo,
  KeyBinding,
  KeybindingOverride,
  KeybindingOverrideEntry,
  ShortcutCategory,
  ShortcutScope,
} from "@/types/keybindings";
import { getPlatform, isMac } from "@/utils/platform";
import { SCALE_MODE_LABELS } from "@/types/remoteDesktop";
import { clock } from "@/utils/clock";

/**
 * All default keybindings for the application.
 *
 * Windows/Linux defaults deliberately avoid common shell, tmux, and readline
 * shortcuts so that termiHub does not silently intercept keystrokes the user
 * intended for the terminal (locally or via SSH). The macOS defaults use the
 * Cmd modifier, which does not collide with shell keybindings, so they keep
 * the more conventional single-modifier form.
 */
/**
 * Action id of the remote-desktop keyboard release chord (#4524). The canvas
 * reads this binding directly via {@link getReleaseChord}; it never fires
 * through the global shortcut engine.
 */
export const RELEASE_CHORD_ACTION = "release-remote-desktop-keyboard";

/** Default release chord: Ctrl+Alt+Shift (Ctrl+Option+Shift on macOS). */
const DEFAULT_RELEASE_CHORD: KeyCombo = { key: "", ctrl: true, alt: true, shift: true };

/**
 * Minimum number of modifiers in a modifier-only chord. A single modifier
 * (e.g. bare Shift) would fire on ordinary typing, and the release chord must
 * stay deliberate yet always reachable, so a rebind can never trap the user.
 */
export const MIN_MODIFIER_ONLY_MODIFIERS = 2;

/** A palette command that ships with no key: Settings ▸ Keyboard lists it as "Not set" (#9478). */
function unboundCommand(action: string, label: string, category: ShortcutCategory): KeyBinding {
  return { action, label, category, macDefault: null, winLinuxDefault: null, configurable: true };
}

/**
 * The palette's app commands (`buildAppCommands`, #6158), bindable with no
 * default key (#9478). Their icon, aliases and runner stay with the command;
 * this is only what Settings ▸ Keyboard lists and a key binds to. A view a
 * setting turned off, "Review plugin updates" with none waiting and "Leave
 * workspace" outside a workspace keep their binding and do nothing on the key.
 * Which keys they get, New connection first, is its own decision.
 */
export const APP_COMMAND_BINDINGS: KeyBinding[] = [
  unboundCommand("new-connection", "New connection…", "connections"),
  unboundCommand("quick-connect", "Quick connect…", "connections"),
  unboundCommand("import-from-tool", "Import from another tool…", "connections"),
  unboundCommand("restore-backup", "Restore from backup…", "connections"),
  unboundCommand("show-view-connections", "Show connections", "navigation"),
  unboundCommand("show-view-files", "Show file browser", "navigation"),
  unboundCommand("show-view-recent-sessions", "Show recent sessions", "navigation"),
  unboundCommand("show-view-workspaces", "Show workspaces", "navigation"),
  unboundCommand("show-view-automations", "Show automations", "navigation"),
  unboundCommand("show-view-network-tools", "Show network tools", "navigation"),
  unboundCommand("show-view-plugins", "Show plugins", "navigation"),
  unboundCommand("network-tool-ping", "Ping host…", "network-tools"),
  unboundCommand("network-tool-traceroute", "Traceroute…", "network-tools"),
  unboundCommand("network-tool-ping-sweep", "Ping sweep…", "network-tools"),
  unboundCommand("network-tool-port-scanner", "Port check…", "network-tools"),
  unboundCommand("network-tool-dns-lookup", "DNS lookup…", "network-tools"),
  unboundCommand("network-tool-wol", "Wake-on-LAN…", "network-tools"),
  unboundCommand("network-tool-open-ports", "View open ports", "network-tools"),
  unboundCommand("open-transfer-view", "Open transfer view…", "navigation"),
  unboundCommand("show-transfers", "Show transfers", "navigation"),
  unboundCommand("review-plugin-updates", "Review plugin updates", "general"),
  unboundCommand("leave-workspace", "Leave workspace", "general"),
  unboundCommand("customize-layout", "Customize layout…", "general"),
  unboundCommand("open-connections", "Open connections", "general"),
  unboundCommand("updates", "Updates", "help"),
  unboundCommand("export-diagnostics", "Export diagnostics…", "help"),
  unboundCommand("crash-reports", "Crash reports…", "help"),
  unboundCommand("documentation", "Documentation", "help"),
  unboundCommand("release-notes", "Release notes for this version", "help"),
  unboundCommand("report-problem", "Report a problem…", "help"),
  unboundCommand("about", "About termiHub", "help"),
  unboundCommand("log-viewer", "Log viewer", "help"),
  unboundCommand("recent-notifications", "Recent notifications", "general"),
];

/**
 * The palette's own sub-picker commands (#9478), bindable with no default key.
 * A key opens the palette on that picker, as Go to tab… does.
 */
export const PALETTE_PICKER_BINDINGS: KeyBinding[] = [
  unboundCommand("browse-files-on", "Browse files on…", "connections"),
  unboundCommand("toggle-favorite", "Toggle favorite…", "connections"),
  unboundCommand("new-service", "New service…", "connections"),
  unboundCommand("agent-from-ssh", "Use SSH connection as remote agent…", "connections"),
  // The tab menu called it "Move to window" before #9476.
  {
    ...unboundCommand("move-tab-to-window", "Move tab to window…", "terminal"),
    formerLabels: ["Move to window"],
  },
  unboundCommand("move-all-tabs-to-window", "Move all tabs to window…", "terminal"),
];

/**
 * The palette's remote agent commands that are not a per-agent row (#9777),
 * bindable with no default key: New remote agent… sits beside New
 * connection… in Get started and binds like it.
 */
export const PALETTE_AGENT_BINDINGS: KeyBinding[] = [
  unboundCommand("new-remote-agent", "New remote agent…", "connections"),
];

export const DEFAULT_BINDINGS: KeyBinding[] = [
  // General
  {
    action: "toggle-sidebar",
    label: "Toggle sidebar",
    category: "general",
    macDefault: { key: "b", meta: true },
    // Avoid Ctrl+B: tmux default prefix key.
    winLinuxDefault: { key: "B", ctrl: true, shift: true },
    configurable: true,
  },
  {
    action: "open-settings",
    label: "Open settings",
    formerLabels: ["Settings"],
    category: "general",
    macDefault: { key: ",", meta: true },
    winLinuxDefault: { key: ",", ctrl: true },
    configurable: true,
  },
  {
    action: "command-palette",
    label: "Open command palette…",
    formerLabels: ["Command palette"],
    category: "general",
    macDefault: { key: "p", meta: true },
    // Cmd+Shift+P is the VS Code habit (#5084). Cmd combos never collide with
    // the shell key map, and no other macOS default uses it.
    macAlternates: [{ key: "P", meta: true, shift: true }],
    // Avoid bare Ctrl+P: readline "previous-history". Ctrl+Shift+P matches the
    // familiar VS Code command-palette shortcut and does not collide with the
    // shell key map.
    winLinuxDefault: { key: "P", ctrl: true, shift: true },
    configurable: true,
  },
  {
    action: "new-window",
    label: "New window",
    category: "general",
    // Opens a new empty native window (#1902). Ctrl/Cmd+Shift+N does not collide
    // with the shell key map and mirrors the familiar "new window" convention.
    macDefault: { key: "N", meta: true, shift: true },
    winLinuxDefault: { key: "N", ctrl: true, shift: true },
    configurable: true,
  },
  {
    action: "quit-app",
    label: "Quit termiHub",
    category: "general",
    // Ships unbound (#7187): Ctrl+Shift+Q is Close tab group (#5316), and Ctrl+Q
    // belongs to the terminal (XON flow control). Windows/Linux reach it from
    // the gear menu and the palette; macOS has Cmd+Q in its app menu.
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "show-services",
    label: "Show services",
    category: "general",
    // Ships unbound (#6028): bind it in Settings.
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "stop-all-services",
    label: "Stop all services",
    category: "general",
    // Ships unbound (#6028); asks first when a connection is open.
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "dismiss-all-notifications",
    label: "Dismiss all notifications",
    category: "general",
    // Ships unbound (#9499); every toast but the loading ones, kept in Recent notifications.
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "lock-passwords",
    label: t("savedPasswords.lock.command"),
    category: "general",
    // Ships unbound (#7141); the palette shows it in master password mode only.
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "show-shortcuts",
    label: "Show keyboard shortcuts (also from terminal)",
    displayLabel: "Show keyboard shortcuts",
    formerLabels: ["Keyboard shortcuts"],
    category: "general",
    macDefault: [
      { key: "k", meta: true },
      { key: "s", meta: true },
    ],
    // Avoid Ctrl+K chord leader: readline "kill-to-end-of-line". Ctrl+F1 is
    // the modifier variant of the F1 "help" key, so it also opens the overlay
    // from inside a terminal (#5194); bare F1 is the yielding companion below.
    winLinuxDefault: { key: "F1", ctrl: true },
    configurable: true,
  },
  {
    action: "show-shortcuts-outside-terminal",
    label: "Show keyboard shortcuts (not from terminal)",
    category: "general",
    sameActionAs: "show-shortcuts",
    // Bare F1 is the long-standing "help" key, but terminal programs own it
    // (htop, mc, nano, vim, …): a focused terminal keeps it, the same as F6
    // (#4773, #5194). Ctrl/Cmd variants above open the overlay from a terminal.
    macDefault: { key: "F1" },
    winLinuxDefault: { key: "F1" },
    configurable: true,
    scope: "yields-to-terminal",
  },

  // Terminal
  {
    action: "new-terminal",
    label: "New terminal",
    category: "terminal",
    macDefault: { key: "`", meta: true, shift: true },
    // "`" is a dead key on German and French keyboards, so the default can't
    // be pressed there (#9410). Cmd+T is free; on Windows/Linux Ctrl+Shift+T
    // is New tab group, so the alternate is Alt+Shift+N.
    macAlternates: [{ key: "t", meta: true }],
    winLinuxDefault: { key: "`", ctrl: true, shift: true },
    winLinuxAlternates: [{ key: "N", alt: true, shift: true }],
    configurable: true,
  },
  {
    action: "close-tab",
    label: "Close tab",
    category: "terminal",
    macDefault: { key: "w", meta: true },
    // Avoid Ctrl+W: readline "delete-word-backward" and vim window-command prefix.
    winLinuxDefault: { key: "W", ctrl: true, shift: true },
    configurable: true,
  },
  {
    action: "next-tab",
    label: "Next tab",
    category: "terminal",
    macDefault: { key: "Tab", ctrl: true },
    winLinuxDefault: { key: "Tab", ctrl: true },
    configurable: true,
  },
  {
    action: "prev-tab",
    label: "Previous tab",
    category: "terminal",
    macDefault: { key: "Tab", ctrl: true, shift: true },
    winLinuxDefault: { key: "Tab", ctrl: true, shift: true },
    configurable: true,
  },
  // Switch to tab N (#6161). The terminal keeps program keys (2026-10-15):
  // Cmd+N on macOS, and Alt+Shift+N elsewhere — Ctrl+Alt is AltGr on many
  // layouts, where it types characters, and Alt+N is readline's numeric argument.
  {
    action: "switch-to-tab-1",
    label: "Switch to tab 1",
    category: "terminal",
    macDefault: { key: "1", meta: true },
    winLinuxDefault: { key: "1", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "switch-to-tab-2",
    label: "Switch to tab 2",
    category: "terminal",
    macDefault: { key: "2", meta: true },
    winLinuxDefault: { key: "2", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "switch-to-tab-3",
    label: "Switch to tab 3",
    category: "terminal",
    macDefault: { key: "3", meta: true },
    winLinuxDefault: { key: "3", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "switch-to-tab-4",
    label: "Switch to tab 4",
    category: "terminal",
    macDefault: { key: "4", meta: true },
    winLinuxDefault: { key: "4", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "switch-to-tab-5",
    label: "Switch to tab 5",
    category: "terminal",
    macDefault: { key: "5", meta: true },
    winLinuxDefault: { key: "5", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "switch-to-tab-6",
    label: "Switch to tab 6",
    category: "terminal",
    macDefault: { key: "6", meta: true },
    winLinuxDefault: { key: "6", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "switch-to-tab-7",
    label: "Switch to tab 7",
    category: "terminal",
    macDefault: { key: "7", meta: true },
    winLinuxDefault: { key: "7", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "switch-to-tab-8",
    label: "Switch to tab 8",
    category: "terminal",
    macDefault: { key: "8", meta: true },
    winLinuxDefault: { key: "8", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "switch-to-tab-9",
    label: "Switch to the last tab",
    category: "terminal",
    macDefault: { key: "9", meta: true },
    winLinuxDefault: { key: "9", alt: true, shift: true },
    configurable: true,
  },
  {
    // Finds an open tab by name in any panel or tab group (#7930). Ships
    // unbound: the palette has it, and its own search finds tabs too.
    action: "go-to-tab",
    label: "Go to tab…",
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "reopen-closed-tab",
    label: "Reopen closed tab",
    category: "terminal",
    // Cmd/Ctrl+Shift+T is New tab group and Cmd+Option+T the toast hotkey;
    // neither Ctrl+Cmd+T nor Alt+Shift+T is a terminal program's key.
    macDefault: { key: "t", meta: true, ctrl: true },
    winLinuxDefault: { key: "T", alt: true, shift: true },
    configurable: true,
  },
  {
    // Pin or unpin the active tab (#7060). The terminal keeps program keys
    // (2026-10-15): Cmd+Option+P on macOS, Alt+Shift+P elsewhere, like the
    // other tab shortcuts; neither is bound to anything else.
    action: "toggle-pin-tab",
    label: "Pin or unpin tab",
    formerLabels: ["Pin tab", "Unpin tab"],
    category: "terminal",
    macDefault: { key: "p", meta: true, alt: true },
    winLinuxDefault: { key: "P", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "clear-terminal",
    label: "Clear terminal",
    category: "terminal",
    macDefault: { key: "K", meta: true, shift: true },
    winLinuxDefault: { key: "K", ctrl: true, shift: true },
    configurable: true,
    scope: "terminal",
  },
  {
    // Un-garbles a terminal a program left broken (#8832): charset, mouse
    // reporting, hidden cursor, alternate screen. Ships unbound: bind it in
    // Settings ▸ Keyboard.
    action: "reset-terminal",
    label: "Reset terminal",
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  {
    action: "find-in-terminal",
    label: "Find in terminal",
    formerLabels: ["Find"],
    category: "terminal",
    macDefault: { key: "f", meta: true },
    winLinuxDefault: { key: "F", ctrl: true, shift: true },
    configurable: true,
    scope: "terminal",
  },
  // Step the find bar's matches with focus left in the terminal (#9864).
  // Cmd+G / Cmd+Shift+G is the macOS find-next convention and never reaches
  // terminal programs; Windows/Linux keys belong to the programs, so there
  // they ship unbound (bind one in Settings ▸ Keyboard).
  {
    action: "find-next-in-terminal",
    label: "Find next in terminal",
    category: "terminal",
    macDefault: { key: "g", meta: true },
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  {
    action: "find-previous-in-terminal",
    label: "Find previous in terminal",
    category: "terminal",
    macDefault: { key: "G", meta: true, shift: true },
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  // Terminal text size of the focused terminal, for this session only (#6754).
  // These keys (and their Shift variants, now the interface size) were the
  // interface zoom before, so the split takes no key away from the shell.
  {
    action: "increase-terminal-text",
    label: "Increase terminal text size",
    category: "terminal",
    macDefault: { key: "=", meta: true },
    winLinuxDefault: { key: "=", ctrl: true },
    configurable: true,
    scope: "terminal",
  },
  {
    action: "decrease-terminal-text",
    label: "Decrease terminal text size",
    category: "terminal",
    macDefault: { key: "-", meta: true },
    winLinuxDefault: { key: "-", ctrl: true },
    configurable: true,
    scope: "terminal",
  },
  {
    action: "reset-terminal-text",
    label: "Reset terminal text size",
    category: "terminal",
    macDefault: { key: "0", meta: true },
    winLinuxDefault: { key: "0", ctrl: true },
    configurable: true,
    scope: "terminal",
  },
  // OSC 133 command marks (#3415). Only meaningful when the shell emits the
  // marks (shell integration); otherwise the keys fall through to the shell.
  // Named "command" like every other command-mark action (#10231); the ids
  // keep "prompt" so stored rebinds still apply.
  // Cmd+Up/Down match macOS terminals (Terminal.app, iTerm2, VS Code); on
  // Windows/Linux Ctrl+Shift+Up/Down avoids Ctrl+Up/Down, which shells and
  // editors use for word/paragraph movement.
  {
    action: "jump-prev-prompt",
    label: "Go to previous command",
    formerLabels: ["Jump to previous prompt"],
    category: "terminal",
    macDefault: { key: "ArrowUp", meta: true },
    winLinuxDefault: { key: "ArrowUp", ctrl: true, shift: true },
    configurable: true,
    scope: "terminal",
  },
  {
    action: "jump-next-prompt",
    label: "Go to next command",
    formerLabels: ["Jump to next prompt"],
    category: "terminal",
    macDefault: { key: "ArrowDown", meta: true },
    winLinuxDefault: { key: "ArrowDown", ctrl: true, shift: true },
    configurable: true,
    scope: "terminal",
  },
  // Jump back to the newest output after scrolling up (#6752); the same as the
  // "Latest output" pill. Cmd+End matches macOS terminals; on Windows/Linux
  // Ctrl+Shift+End is Windows Terminal's scroll-to-bottom, and leaves the
  // unmodified and Shift+End keys to editors in the terminal.
  {
    action: "scroll-to-latest-output",
    label: "Scroll to latest output",
    category: "terminal",
    macDefault: { key: "End", meta: true },
    winLinuxDefault: { key: "End", ctrl: true, shift: true },
    configurable: true,
    scope: "terminal",
  },
  {
    action: "select-last-command-output",
    label: "Select last command output",
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  {
    action: "copy-last-command-output",
    label: "Copy last command output",
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  {
    action: "move-tab-to-new-window",
    label: "Move tab to new window",
    formerLabels: ["Move to new window"],
    category: "terminal",
    // Ships unbound: the primary surface is the tab context menu (#1901); this
    // entry exists so the action is command-palette reachable.
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "toggle-macro-recording",
    label: "Record automation",
    formerLabels: ["Record automation (start/stop)"],
    category: "terminal",
    // Ships unbound to avoid colliding with shell/tmux/vim keys; the user can
    // assign a binding in Settings. Reachable now via the toolbar button and the
    // command palette.
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  {
    // Goes on with an automation that waits for the user (#6025). Unbound like
    // Record: the bar above the terminals and the command palette have it.
    action: "continue-automation",
    label: "Continue the waiting automation",
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "toggle-session-logging",
    label: "Log session output",
    formerLabels: ["Toggle session logging"],
    category: "terminal",
    // Ships unbound (#5779): every free Ctrl+Shift / Alt+Shift letter that reads
    // as "log" is either taken or a key terminal programs expect, and logging is
    // an occasional action. Bind it in Settings; the "…" menu row then names it.
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "play-macro",
    label: "Run automation…",
    category: "terminal",
    // Ships unbound like Record automation (#5779). Opens the run picker, or stops
    // a running playback, exactly like the "…" menu row.
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  // ── Serial line control (#6753) ─────────────────────────────────────────
  // Ship unbound: the terminal menus and the palette have them, and every key
  // a serial console might send must reach the device.
  {
    action: "serial-send-break",
    // One action for serial and telnet tabs (#9546); the id stays so a
    // binding made for serial keeps working.
    label: "Send break",
    formerLabels: ["Serial: send break", "Send serial break"],
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  {
    // A telnet tab's Are You There (`IAC AYT`, #9570): asks the server to
    // answer that it is alive. Unbound like Send break; telnet tabs only.
    action: "telnet-are-you-there",
    label: "Are you there",
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  {
    action: "serial-toggle-dtr",
    // A check-box base name (#8743): "✓ Assert DTR" while DTR is on.
    label: "Assert DTR",
    formerLabels: ["Serial: toggle DTR", "DTR"],
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  {
    action: "serial-toggle-rts",
    label: "Assert RTS",
    formerLabels: ["Serial: toggle RTS", "RTS"],
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  {
    action: "serial-pulse-dtr",
    label: "Pulse DTR (reset board)",
    formerLabels: ["Serial: pulse DTR (reset board)"],
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  // Local echo and line ending (#7110), unbound like the line actions.
  {
    action: "serial-toggle-local-echo",
    label: "Echo input locally",
    formerLabels: ["Serial: toggle local echo", "Local echo"],
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  {
    action: "serial-line-ending-cr",
    label: "Serial: line ending CR",
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  {
    action: "serial-line-ending-lf",
    label: "Serial: line ending LF",
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  {
    action: "serial-line-ending-crlf",
    label: "Serial: line ending CR+LF",
    category: "terminal",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "terminal",
  },
  {
    action: "toggle-broadcast",
    label: "Broadcast input",
    formerLabels: ["Toggle broadcast input"],
    category: "terminal",
    macDefault: { key: "B", meta: true, shift: true },
    // Ctrl+Shift+B is already the default for toggle-sidebar on Windows/Linux
    // (relocated there to dodge tmux's Ctrl+B prefix), so broadcast adopts the
    // Alt+Shift+<letter> pattern shared with split/focus rather than colliding.
    // The macOS default is Cmd+Shift+B (free there,
    // since toggle-sidebar uses Cmd+B). See #1958.
    winLinuxDefault: { key: "B", alt: true, shift: true },
    configurable: true,
  },

  // Clipboard
  {
    action: "copy",
    label: "Copy selection",
    category: "clipboard",
    macDefault: { key: "c", meta: true },
    winLinuxDefault: { key: "C", ctrl: true, shift: true },
    configurable: true,
    scope: "editor-delegated",
  },
  {
    action: "paste",
    label: "Paste",
    category: "clipboard",
    macDefault: { key: "v", meta: true },
    winLinuxDefault: { key: "V", ctrl: true, shift: true },
    configurable: true,
    scope: "editor-delegated",
  },
  {
    action: "select-all",
    label: "Select all",
    category: "clipboard",
    macDefault: { key: "a", meta: true },
    winLinuxDefault: { key: "A", ctrl: true, shift: true },
    configurable: true,
    scope: "editor-delegated",
  },

  // Navigation / Split
  {
    action: "split-right",
    label: "Split right",
    formerLabels: ["Split terminal right"],
    category: "navigation",
    macDefault: { key: "\\", meta: true },
    // "\" needs Option/AltGr on German and French keyboards (#9410): Cmd+D is
    // iTerm2's split key, Alt+Shift+D the Windows Terminal one.
    macAlternates: [{ key: "d", meta: true }],
    // Avoid Ctrl+\: sends SIGQUIT (force-kill) to foreground process.
    winLinuxDefault: { key: "\\", alt: true, shift: true },
    winLinuxAlternates: [{ key: "D", alt: true, shift: true }],
    configurable: true,
  },
  {
    action: "split-down",
    label: "Split down",
    formerLabels: ["Split terminal down"],
    category: "navigation",
    macDefault: { key: "\\", meta: true, shift: true },
    // iTerm2's split-down key; "\" needs Option on German and French (#9410).
    macAlternates: [{ key: "D", meta: true, shift: true }],
    // Sibling to split-right; "-" reads as a horizontal divider for a downward split.
    winLinuxDefault: { key: "-", alt: true, shift: true },
    // "-" is on the 6 key on French AZERTY, where Shift types "6" (#9415).
    // Terminator splits down with Ctrl+Shift+O.
    winLinuxAlternates: [{ key: "O", alt: true, shift: true }],
    configurable: true,
  },
  {
    action: "close-panel",
    label: "Close panel",
    category: "navigation",
    // Closes the active split panel (#5779), confirming first when it holds
    // live sessions or unsaved editors. Sits beside Close tab (Cmd+W) and Close
    // tab group (Cmd+Shift+W) on macOS. Win/Linux follows the Alt+Shift pattern
    // of Split right / Split down: Ctrl+Shift+W is Close tab, bare Ctrl+W and
    // Alt+W belong to readline / vim, and Ctrl+Alt is AltGr on many layouts.
    macDefault: { key: "w", meta: true, alt: true },
    winLinuxDefault: { key: "W", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "focus-up",
    label: "Focus panel above",
    category: "navigation",
    macDefault: { key: "ArrowUp", meta: true, alt: true },
    // Avoid Ctrl+Alt+Arrow: GNOME/KDE workspace switching and Intel-driver screen rotation.
    winLinuxDefault: { key: "ArrowUp", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "focus-down",
    label: "Focus panel below",
    category: "navigation",
    macDefault: { key: "ArrowDown", meta: true, alt: true },
    winLinuxDefault: { key: "ArrowDown", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "focus-left",
    label: "Focus panel left",
    category: "navigation",
    macDefault: { key: "ArrowLeft", meta: true, alt: true },
    winLinuxDefault: { key: "ArrowLeft", alt: true, shift: true },
    configurable: true,
  },
  {
    action: "focus-right",
    label: "Focus panel right",
    category: "navigation",
    macDefault: { key: "ArrowRight", meta: true, alt: true },
    winLinuxDefault: { key: "ArrowRight", alt: true, shift: true },
    configurable: true,
  },
  // Move tab to panel (#6750): the keyboard path into an existing panel,
  // mirroring Focus panel. macOS adds Shift to the Focus panel chord; on
  // Windows/Linux Ctrl+Alt+Shift+Arrow moves the window to another workspace
  // (GNOME, KDE), so they ship unbound there.
  {
    action: "move-tab-to-panel-left",
    label: "Move tab to panel left",
    category: "navigation",
    macDefault: { key: "ArrowLeft", meta: true, alt: true, shift: true },
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "move-tab-to-panel-right",
    label: "Move tab to panel right",
    category: "navigation",
    macDefault: { key: "ArrowRight", meta: true, alt: true, shift: true },
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "move-tab-to-panel-up",
    label: "Move tab to panel above",
    category: "navigation",
    macDefault: { key: "ArrowUp", meta: true, alt: true, shift: true },
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "move-tab-to-panel-down",
    label: "Move tab to panel below",
    category: "navigation",
    macDefault: { key: "ArrowDown", meta: true, alt: true, shift: true },
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "merge-panel",
    label: "Merge panels",
    formerLabels: ["Merge panel into its neighbour"],
    category: "navigation",
    // Moves every tab of the active split into the neighbour that takes its
    // space and drops the split, ending no session (#6750). Ships unbound;
    // the panel toolbar and the panel-close dialog offer it too.
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "even-out-panels",
    label: "Even out panels",
    category: "navigation",
    // Gives every panel of each split the same size (#7062); double-clicking a
    // divider does it for the two panels beside it. Ships unbound, like Merge
    // panel; the palette and the "…" menu offer it.
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  // Resize the active panel from the keyboard (#8865): one step is 24 px,
  // clamped to the panel floor. macOS uses Cmd+Ctrl+Arrow, which no terminal
  // program receives and macOS leaves free. Windows/Linux ship unbound:
  // Alt+Shift+Arrow is Focus panel, Ctrl+Shift+Arrow is Go to previous/next
  // command and word selection, and Ctrl+Alt(+Shift)+Arrow switches or moves
  // GNOME/KDE workspaces.
  {
    action: "grow-panel-width",
    label: "Grow panel width",
    category: "navigation",
    macDefault: { key: "ArrowRight", meta: true, ctrl: true },
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "shrink-panel-width",
    label: "Shrink panel width",
    category: "navigation",
    macDefault: { key: "ArrowLeft", meta: true, ctrl: true },
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "grow-panel-height",
    label: "Grow panel height",
    category: "navigation",
    macDefault: { key: "ArrowDown", meta: true, ctrl: true },
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "shrink-panel-height",
    label: "Shrink panel height",
    category: "navigation",
    macDefault: { key: "ArrowUp", meta: true, ctrl: true },
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "focus-next-region",
    label: "Focus next region",
    category: "navigation",
    // F6 / Shift+F6 cycle the shell landmarks (activity bar, sidebar, terminal
    // area, status bar), as in VS Code and browsers (#4773). A focused terminal
    // keeps the bare keys for its program (Midnight Commander, …), so these
    // yield there; the Ctrl/Cmd variants below cycle from inside a terminal.
    macDefault: { key: "F6" },
    winLinuxDefault: { key: "F6" },
    configurable: true,
    scope: "yields-to-terminal",
  },
  {
    action: "focus-prev-region",
    label: "Focus previous region",
    category: "navigation",
    macDefault: { key: "F6", shift: true },
    winLinuxDefault: { key: "F6", shift: true },
    configurable: true,
    scope: "yields-to-terminal",
  },
  {
    action: "focus-next-region-anywhere",
    label: "Focus next region (also from terminal)",
    category: "navigation",
    sameActionAs: "focus-next-region",
    // Cmd on macOS: Ctrl+F6 is the system "move focus to floating window" key.
    macDefault: { key: "F6", meta: true },
    // A Mac keyboard's top row sends media keys unless fn is held, so Cmd+F6
    // toggles Do Not Disturb there (#9411). Cmd+Esc needs no fn, is a named key
    // on every layout, and is no macOS shortcut (Cmd+Option+Esc is Force
    // Quit). Not Ctrl+Option+Tab: that is VoiceOver's "pass the next key".
    // Being global, it also cycles the landmarks outside a terminal.
    macAlternates: [{ key: "Escape", meta: true }],
    winLinuxDefault: { key: "F6", ctrl: true },
    configurable: true,
  },
  {
    action: "focus-prev-region-anywhere",
    label: "Focus previous region (also from terminal)",
    category: "navigation",
    sameActionAs: "focus-prev-region",
    macDefault: { key: "F6", meta: true, shift: true },
    // See focus-next-region-anywhere (#9411).
    macAlternates: [{ key: "Escape", meta: true, shift: true }],
    winLinuxDefault: { key: "F6", ctrl: true, shift: true },
    configurable: true,
  },
  {
    // "Maximize panel", not "zoom" (#6754): zoom is the text and interface size.
    action: "zoom-panel",
    label: "Maximize panel",
    category: "navigation",
    macDefault: { key: "Enter", meta: true, shift: true },
    winLinuxDefault: { key: "Enter", ctrl: true, shift: true },
    configurable: true,
  },
  // Interface size (CSS zoom of the whole window). The action ids keep their
  // old "zoom-*" names so a binding the user saved still drives the same
  // thing; the defaults moved to Shift (#6754) because the plain keys now
  // change the terminal text size, as in every other terminal.
  {
    action: "zoom-in",
    label: "Increase interface size",
    category: "navigation",
    macDefault: { key: "=", meta: true, shift: true },
    winLinuxDefault: { key: "=", ctrl: true, shift: true },
    configurable: true,
  },
  {
    action: "zoom-out",
    label: "Decrease interface size",
    category: "navigation",
    macDefault: { key: "-", meta: true, shift: true },
    winLinuxDefault: { key: "-", ctrl: true, shift: true },
    configurable: true,
  },
  {
    action: "zoom-reset",
    label: "Reset interface size",
    category: "navigation",
    macDefault: { key: "0", meta: true, shift: true },
    winLinuxDefault: { key: "0", ctrl: true, shift: true },
    configurable: true,
  },

  // Tab Groups
  {
    action: "new-tab-group",
    label: "New tab group",
    category: "tab-groups",
    macDefault: { key: "t", meta: true, shift: true },
    winLinuxDefault: { key: "t", ctrl: true, shift: true },
    configurable: true,
  },
  {
    action: "close-tab-group",
    label: "Close tab group",
    formerLabels: ["Close group"],
    category: "tab-groups",
    macDefault: { key: "w", meta: true, shift: true },
    // Ctrl+Shift+W is Close Tab on Win/Linux. Ctrl+Shift+Q is the usual Linux
    // "quit" chord, so a user expecting quit would lose a whole group (#5316).
    // Ctrl+Shift+F4 follows the Windows Ctrl+F4 "close document" convention and
    // carries modifiers, so it also works from inside a terminal.
    winLinuxDefault: { key: "F4", ctrl: true, shift: true },
    configurable: true,
  },
  {
    // Picks the group in the palette (#9418). Ships unbound: the default-key
    // issues choose its key, and the tab menu and the palette have it.
    action: "move-tab-to-tab-group",
    label: "Move tab to tab group…",
    category: "tab-groups",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
  },
  {
    action: "next-tab-group",
    label: "Next tab group",
    category: "tab-groups",
    macDefault: { key: "]", meta: true, shift: true },
    // "[" and "]" need Option/AltGr on German and French keyboards (#9410);
    // PageDown/PageUp switch tabs this way in browsers and editors.
    macAlternates: [{ key: "PageDown", meta: true, shift: true }],
    winLinuxDefault: { key: "]", ctrl: true, shift: true },
    winLinuxAlternates: [{ key: "PageDown", ctrl: true, shift: true }],
    configurable: true,
  },
  {
    action: "prev-tab-group",
    label: "Previous tab group",
    category: "tab-groups",
    macDefault: { key: "[", meta: true, shift: true },
    // See next-tab-group (#9410).
    macAlternates: [{ key: "PageUp", meta: true, shift: true }],
    winLinuxDefault: { key: "[", ctrl: true, shift: true },
    winLinuxAlternates: [{ key: "PageUp", ctrl: true, shift: true }],
    configurable: true,
  },

  // File browser
  {
    action: "edit-file-browser-path",
    label: "Edit file browser path",
    category: "navigation",
    // Cmd/Ctrl+L focuses the location field in file managers and browsers
    // (#5540). Scoped to a focused file browser or transfer pane, which match
    // it themselves, so a terminal keeps Ctrl+L (clear screen).
    macDefault: { key: "l", meta: true },
    winLinuxDefault: { key: "l", ctrl: true },
    configurable: true,
    scope: "file-browser",
  },
  // Back / Forward through the folders a file browser or transfer pane showed
  // (#7101): Finder's Cmd+[ / Cmd+], Explorer's and Nautilus' Alt+Left /
  // Alt+Right. On macOS, Safari's Cmd+Left / Cmd+Right also work, on any
  // layout: a German keyboard has no plain "[" key. Scoped like the path
  // editor, so they never reach a terminal and stay clear of Focus panel
  // (Alt+Shift+Arrow, Cmd+Alt+Arrow), tab reordering (Mod+Shift+Arrow) and the
  // tab-group keys (Cmd/Ctrl+Shift+[ / ]).
  {
    action: "file-browser-back",
    label: "File browser: back",
    category: "navigation",
    macDefault: { key: "[", meta: true },
    macAlternates: [{ key: "ArrowLeft", meta: true }],
    winLinuxDefault: { key: "ArrowLeft", alt: true },
    configurable: true,
    scope: "file-browser",
  },
  {
    action: "file-browser-forward",
    label: "File browser: forward",
    category: "navigation",
    macDefault: { key: "]", meta: true },
    macAlternates: [{ key: "ArrowRight", meta: true }],
    winLinuxDefault: { key: "ArrowRight", alt: true },
    configurable: true,
    scope: "file-browser",
  },
  // Undo the last move or rename in a focused file browser or transfer pane
  // (#9600), as in Finder and Explorer. Scoped like the keys above, so a
  // terminal and the file editor keep their own Cmd/Ctrl+Z.
  {
    action: "file-browser-undo",
    label: "File browser: undo move or rename",
    category: "navigation",
    macDefault: { key: "z", meta: true },
    winLinuxDefault: { key: "z", ctrl: true },
    configurable: true,
    scope: "file-browser",
  },

  // File editor (#8666). Scoped to a focused file editor, which matches these
  // keys itself before Monaco sees them, so they never reach a terminal: Ctrl+S
  // (XOFF), Ctrl+F, Ctrl+H and Ctrl+G stay with the shell there. The defaults
  // are the editor keys people know: Monaco's and VS Code's.
  //
  // `editor-save` saves the open editor, whichever it is: a file, or a
  // connection, tunnel, file server or workspace editor tab (#10061), so it is
  // called "Save" (#10066). The id stays, so existing rebinds keep working.
  {
    action: "editor-save",
    label: "Save",
    formerLabels: ["Save file"],
    category: "editor",
    macDefault: { key: "s", meta: true },
    winLinuxDefault: { key: "s", ctrl: true },
    configurable: true,
    scope: "editor",
  },
  {
    action: "editor-find",
    label: "Find in file",
    formerLabels: ["Find…"],
    category: "editor",
    macDefault: { key: "f", meta: true },
    winLinuxDefault: { key: "f", ctrl: true },
    configurable: true,
    scope: "editor",
  },
  {
    action: "editor-replace",
    label: "Replace in file",
    formerLabels: ["Replace…"],
    category: "editor",
    macDefault: { key: "f", meta: true, alt: true },
    winLinuxDefault: { key: "h", ctrl: true },
    configurable: true,
    scope: "editor",
  },
  {
    action: "editor-go-to-line",
    label: "Go to line…",
    category: "editor",
    macDefault: { key: "g", ctrl: true },
    winLinuxDefault: { key: "g", ctrl: true },
    configurable: true,
    scope: "editor",
  },
  {
    // Revert to saved (#9233): no default key, so it cannot discard edits by
    // accident; the palette and the editor's right-click menu run it.
    action: "editor-revert",
    label: "Revert to saved",
    category: "editor",
    macDefault: null,
    winLinuxDefault: null,
    configurable: true,
    scope: "editor",
  },

  // Remote desktop
  {
    action: RELEASE_CHORD_ACTION,
    label: "Release remote desktop keyboard",
    category: "remote-desktop",
    // The only keyboard way out of a focused remote-desktop canvas, which
    // forwards every other key to the remote machine (#4328, #4524). A
    // modifier-only chord, so it cannot collide with any key the remote needs.
    macDefault: DEFAULT_RELEASE_CHORD,
    winLinuxDefault: DEFAULT_RELEASE_CHORD,
    configurable: true,
    scope: "remote-desktop",
    modifierOnly: true,
  },
  // The toolbar's actions (#9545), unbound so every key still reaches the
  // remote machine. Matched by the remote desktop tab itself (scope
  // `remote-desktop`), so a bound key works while the canvas holds the
  // keyboard and a terminal never loses it.
  {
    ...unboundCommand("remote-desktop-send-ctrl-alt-del", "Send Ctrl+Alt+Del", "remote-desktop"),
    scope: "remote-desktop",
  },
  {
    ...unboundCommand("remote-desktop-send-windows-key", "Send Windows key", "remote-desktop"),
    scope: "remote-desktop",
  },
  {
    ...unboundCommand(
      "remote-desktop-toggle-clipboard",
      "Remote desktop clipboard",
      "remote-desktop"
    ),
    scope: "remote-desktop",
  },
  {
    ...unboundCommand("remote-desktop-toggle-files", "Remote desktop files", "remote-desktop"),
    scope: "remote-desktop",
  },
  {
    ...unboundCommand(
      "remote-desktop-scale-fit",
      `Scaling: ${SCALE_MODE_LABELS.fit}`,
      "remote-desktop"
    ),
    scope: "remote-desktop",
  },
  {
    ...unboundCommand(
      "remote-desktop-scale-pixel",
      `Scaling: ${SCALE_MODE_LABELS.pixel}`,
      "remote-desktop"
    ),
    scope: "remote-desktop",
  },
  {
    ...unboundCommand(
      "remote-desktop-scale-match",
      `Scaling: ${SCALE_MODE_LABELS.match}`,
      "remote-desktop"
    ),
    scope: "remote-desktop",
  },
  {
    ...unboundCommand("remote-desktop-toggle-fullscreen", "Full screen", "remote-desktop"),
    scope: "remote-desktop",
  },
  {
    ...unboundCommand("remote-desktop-disconnect", "Disconnect remote desktop", "remote-desktop"),
    scope: "remote-desktop",
  },

  // Palette commands without a default key (#9478)
  ...APP_COMMAND_BINDINGS,
  ...PALETTE_AGENT_BINDINGS,
  ...PALETTE_PICKER_BINDINGS,
];

/** Active user overrides. */
let overrides: KeybindingOverride[] = [];

/**
 * Sentinel combo that marks an action as explicitly unbound by the user.
 *
 * Unbinding is stored as an override with an empty key so the action does not
 * fall back to its platform default — that fallback is exactly what the user is
 * opting out of. It round-trips through serialization as an empty string.
 */
export const UNBOUND_COMBO: KeyCombo = { key: "" };

/**
 * Whether a resolved combo represents an explicit "unbound" state — an empty
 * key with no meaningful modifiers. An unbound override is deliberately kept
 * (rather than removed) so the action stays cleared instead of reverting to its
 * platform default on the next launch.
 */
export function isUnboundCombo(combo: KeyCombo | KeyCombo[] | null | undefined): boolean {
  if (!combo) return false;
  if (Array.isArray(combo)) {
    return combo.length === 0 || combo.every(isEmptyCombo);
  }
  return isEmptyCombo(combo);
}

/** An empty key with no modifiers — the unbound sentinel shape. */
function isEmptyCombo(combo: KeyCombo): boolean {
  return combo.key === "" && comboModifierCount(combo) === 0;
}

/** How many modifiers a combo holds. */
export function comboModifierCount(combo: KeyCombo): number {
  return [combo.ctrl, combo.shift, combo.alt, combo.meta].filter(Boolean).length;
}

/**
 * Whether a binding is a modifier-only chord — a single combo with an empty
 * key and at least one modifier (e.g. Ctrl+Alt+Shift).
 */
export function isModifierOnlyCombo(combo: KeyCombo | KeyCombo[] | null | undefined): boolean {
  if (!combo || Array.isArray(combo)) return false;
  return combo.key === "" && comboModifierCount(combo) > 0;
}

/**
 * Whether a binding is a usable modifier-only chord: modifier-only and holding
 * at least {@link MIN_MODIFIER_ONLY_MODIFIERS} modifiers (#4524).
 */
export function isValidModifierOnlyCombo(
  combo: KeyCombo | KeyCombo[] | null | undefined
): combo is KeyCombo {
  return (
    isModifierOnlyCombo(combo) &&
    comboModifierCount(combo as KeyCombo) >= MIN_MODIFIER_ONLY_MODIFIERS
  );
}

/**
 * The effective remote-desktop keyboard release chord (#4524). Falls back to
 * the default whenever the stored override is missing, unbound or otherwise
 * unusable (e.g. a hand-edited settings file or an imported JSON naming a
 * single modifier), so the canvas always has a working escape.
 */
export function getReleaseChord(): KeyCombo {
  const effective = getEffectiveCombo(RELEASE_CHORD_ACTION);
  return isValidModifierOnlyCombo(effective) ? effective : DEFAULT_RELEASE_CHORD;
}

/** The release chord formatted for display, e.g. `Ctrl+Shift+Alt`. */
export function getReleaseChordLabel(mac: boolean = isMac()): string {
  return formatComboForDisplay(getReleaseChord(), mac);
}

/**
 * Whether a keyboard event holds every modifier of a modifier-only chord.
 * Extra held modifiers still match, so the escape stays reachable.
 */
export function eventHoldsModifiers(
  event: Pick<KeyboardEvent, "ctrlKey" | "shiftKey" | "altKey" | "metaKey">,
  combo: KeyCombo
): boolean {
  if (comboModifierCount(combo) === 0) return false;
  if (combo.ctrl && !event.ctrlKey) return false;
  if (combo.shift && !event.shiftKey) return false;
  if (combo.alt && !event.altKey) return false;
  if (combo.meta && !event.metaKey) return false;
  return true;
}

/** Serialize a KeyCombo to a human-readable string like "Ctrl+Shift+C". */
export function serializeCombo(combo: KeyCombo): string {
  const parts: string[] = [];
  if (combo.ctrl) parts.push("Ctrl");
  if (combo.shift) parts.push("Shift");
  if (combo.alt) parts.push("Alt");
  if (combo.meta) parts.push("Cmd");
  // A modifier-only chord (#4524) serializes as just its modifiers
  // ("Ctrl+Shift+Alt"), which parseCombo reads back with an empty key.
  if (combo.key !== "" || parts.length === 0) parts.push(normalizeKeyDisplay(combo.key));
  return parts.join("+");
}

/** Serialize a combo or chord sequence to a string. */
export function serializeBinding(combo: KeyCombo | KeyCombo[]): string {
  if (Array.isArray(combo)) {
    return combo.map(serializeCombo).join(" ");
  }
  return serializeCombo(combo);
}

/**
 * Format a combo for **display only** (#4598) — never for persistence.
 *
 * Differs from {@link serializeCombo} (which is also the stored override
 * format consumed by {@link parseBinding} and must stay byte-identical) in two
 * ways:
 *
 * - A single-character key is upper-cased, so `{ key: "b", meta: true }`
 *   renders as `Cmd+B` rather than `Cmd+b`, matching the Win/Linux default
 *   that already stores `B`.
 * - Modifiers follow the platform convention:
 *   - macOS: `Ctrl+Option+Shift+Cmd+Key`, Apple's order (⌃⌥⇧⌘) as the native
 *     menu bar writes it (#9144), e.g. `Ctrl+Option+Shift+Cmd+T`
 *   - Windows/Linux: `Ctrl+Shift+Alt+Win+Key` (e.g. `Ctrl+Shift+T`)
 *
 * - The meta key is named as the platform names it (#7188): `Cmd` on macOS,
 *   `Win` on Windows and `Super` on Linux (see {@link metaKeyDisplayName}).
 * - The alt key is `Option` on macOS, as Mac keyboards label it, and `Alt`
 *   elsewhere (#9144, see {@link altKeyDisplayName}).
 *
 * Words, not the ⌃⌥⇧⌘ glyphs: one text serves the key caps, tooltips, menus,
 * toasts and screen readers, and reads the same as termiHub's docs.
 *
 * `mac` selects the convention; it defaults to the current platform. Pass it
 * explicitly to render the other platform's defaults (shortcuts overlay).
 */
export function formatComboForDisplay(combo: KeyCombo, mac: boolean = isMac()): string {
  const parts: string[] = [];
  if (mac) {
    if (combo.ctrl) parts.push("Ctrl");
    if (combo.alt) parts.push(altKeyDisplayName(true));
    if (combo.shift) parts.push("Shift");
    if (combo.meta) parts.push(metaKeyDisplayName(true));
  } else {
    if (combo.ctrl) parts.push("Ctrl");
    if (combo.shift) parts.push("Shift");
    if (combo.alt) parts.push(altKeyDisplayName(false));
    if (combo.meta) parts.push(metaKeyDisplayName(false));
  }
  const key = normalizeKeyDisplay(combo.key);
  // A modifier-only chord (#4524) shows just its modifiers.
  if (key !== "" || parts.length === 0) parts.push(key.length === 1 ? key.toUpperCase() : key);
  return parts.join("+");
}

/**
 * The modifiers to suggest for a shortcut that must also work in a terminal
 * (#7188): "Ctrl, Option or Cmd" on macOS (#9144), "Ctrl or Alt" on Windows
 * and Linux. The Win and Super keys mostly belong to the desktop there, so they
 * are not suggested.
 */
export function suggestedModifiersText(mac: boolean = isMac()): string {
  return mac ? "Ctrl, Option or Cmd" : "Ctrl or Alt";
}

/**
 * The alt key's display name (#9144): `Option` on macOS, as Mac keyboards and
 * macOS label it, `Alt` on Windows and Linux. Display only: the stored format
 * ({@link serializeCombo}) always says `Alt`.
 */
export function altKeyDisplayName(mac: boolean = isMac()): string {
  return mac ? "Option" : "Alt";
}

/**
 * The meta key's display name (#7188): `Cmd` on macOS, `Win` on Windows and
 * `Super` on Linux. With `mac` false on a Mac (the shortcuts overlay showing
 * the Windows/Linux defaults) it is `Win`, the more common of the two. Display
 * only: the stored format ({@link serializeCombo}) always says `Cmd`.
 */
export function metaKeyDisplayName(mac: boolean = isMac()): string {
  if (mac) return "Cmd";
  return getPlatform() === "linux" ? "Super" : "Win";
}

/**
 * What joins the steps of a chord on screen (#8406): `Cmd+K, then Cmd+S`, so
 * two steps never read as one run of keys. The stored form keeps its space.
 */
export const CHORD_STEP_SEPARATOR = ", then ";

/**
 * Format a combo or chord sequence for display (see
 * {@link formatComboForDisplay}). A chord's steps are joined by
 * {@link CHORD_STEP_SEPARATOR}, e.g. `Cmd+K, then Cmd+S`, everywhere a key is
 * shown: menus, the shortcuts overlay, Settings and the cheat sheet. Display
 * only — use {@link serializeBinding} to persist.
 */
export function formatBindingForDisplay(
  combo: KeyCombo | KeyCombo[],
  mac: boolean = isMac()
): string {
  if (Array.isArray(combo)) {
    return combo.map((c) => formatComboForDisplay(c, mac)).join(CHORD_STEP_SEPARATOR);
  }
  return formatComboForDisplay(combo, mac);
}

/**
 * An automation's stored hotkey (`serializeCombo`'s text, e.g.
 * `Shift+Alt+Cmd+K`) as every other key is shown (#9776): `Option+Shift+Cmd+K`
 * on macOS, `Shift+Alt+Win+K` on Windows. Display only; the trigger keeps the
 * stored text. An empty hotkey is empty.
 */
export function formatHotkeyForDisplay(binding: string, mac: boolean = isMac()): string {
  const stored = binding.trim();
  return stored === "" ? "" : formatBindingForDisplay(parseBinding(stored), mac);
}

/** Normalize key names for display. */
function normalizeKeyDisplay(key: string): string {
  const MAP: Record<string, string> = {
    " ": "Space",
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    Escape: "Esc",
  };
  return MAP[key] ?? key;
}

/** Parse a serialized combo string back into a KeyCombo. */
export function parseCombo(str: string): KeyCombo {
  const parts = str.split("+");
  const combo: KeyCombo = { key: "" };

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === "ctrl") combo.ctrl = true;
    else if (lower === "shift") combo.shift = true;
    else if (lower === "alt") combo.alt = true;
    else if (lower === "cmd" || lower === "meta") combo.meta = true;
    else combo.key = part;
  }

  return combo;
}

/** Parse a serialized binding string (single combo or chord) back into KeyCombo or KeyCombo[]. */
export function parseBinding(str: string): KeyCombo | KeyCombo[] {
  const parts = str.split(" ");
  if (parts.length === 1) {
    return parseCombo(parts[0]);
  }
  return parts.map(parseCombo);
}

/**
 * Map of keys produced by holding Shift to their unshifted base key.
 * Used so that e.g. Cmd+Shift+= (producing "+") matches a binding for "=".
 */
const SHIFT_KEY_TO_BASE: Record<string, string> = {
  "+": "=",
  _: "-",
};

/**
 * The character Shift produces on each US-layout punctuation key, mapped back to
 * the key. A binding that requires Shift on a punctuation key (Ctrl+Shift+`) is
 * written with the unshifted key, but a real key press reports the shifted
 * character (`~`) as `event.key` (#4979).
 */
const SHIFTED_PUNCT_TO_BASE: Record<string, string> = {
  "~": "`",
  _: "-",
  "+": "=",
  "{": "[",
  "}": "]",
  "|": "\\",
  ":": ";",
  '"': "'",
  "<": ",",
  ">": ".",
  "?": "/",
};

/**
 * Physical-key `KeyboardEvent.code` for a combo whose key is a single Latin
 * letter or digit, or `null` for anything else (punctuation, named keys like
 * `Tab`/`Enter`/`ArrowUp`/`F1`, multi-char keys).
 *
 * Letters map to `KeyA`…`KeyZ` and digits to `Digit0`…`Digit9` — the
 * layout-independent codes that always identify the physical key regardless of
 * which character it produces on the active keyboard layout. This is what makes
 * `Ctrl/Cmd+<letter/digit>` shortcuts fire on the same physical key on a
 * non-US/non-Latin layout, where the produced `event.key` differs.
 */
function comboKeyToCode(key: string): string | null {
  if (key.length !== 1) return null;
  if (key >= "a" && key <= "z") return `Key${key.toUpperCase()}`;
  if (key >= "A" && key <= "Z") return `Key${key}`;
  if (key >= "0" && key <= "9") return `Digit${key}`;
  return null;
}

/**
 * Whether the event's key input matches the combo's key.
 *
 * For letter/digit position shortcuts we compare the *physical* key
 * (`event.code`) so the shortcut is layout-independent. We fall back to the
 * produced character (`event.key`, case-insensitive) for punctuation and named
 * keys — which are intentionally matched by character — and for environments
 * that supply no `event.code` (e.g. some synthetic test events).
 *
 * Exported so ad-hoc handlers (e.g. a list's Ctrl/Cmd+A select-all) share the
 * same layout-independent matching as the keybinding service (#4374). Accepts a
 * React synthetic event as well, since only `key`/`code` are read.
 */
export function eventKeyMatches(
  event: Pick<KeyboardEvent, "key" | "code">,
  comboKey: string
): boolean {
  const code = comboKeyToCode(comboKey);
  if (code && event.code) {
    return event.code === code;
  }
  return event.key === comboKey || event.key.toLowerCase() === comboKey.toLowerCase();
}

/**
 * Keys a layout types without Shift that US layouts type with Shift, mapped to
 * the US key a binding names. German (and other) layouts have "+" as its own
 * key, so Ctrl++ there is the Ctrl+= text-size shortcut (#6754).
 */
const UNSHIFTED_LAYOUT_ALIAS: Record<string, string> = {
  "+": "=",
};

/**
 * Shifted characters of layout keys that type "+" without Shift, by physical
 * key: `code` -> the character Shift gives there -> the US key a binding names.
 *
 * On German, Austrian, Spanish and Italian layouts "+" is its own key where US
 * has "]" (code `BracketRight`) and Shift on it types "*"; Portuguese has the
 * same key where US has "[" (#6769). So Ctrl+Shift++ there reports "*", and a
 * binding for Shift+= (the interface size) would never fire from the "+" key.
 * Keyed by code and character together, so US Ctrl+Shift+8 ("*") and
 * Ctrl+Shift+] ("}") stay untouched; Shift combos are never shell-reserved.
 */
const LAYOUT_SHIFTED_ALIAS: Record<string, Record<string, string>> = {
  BracketRight: { "*": "=" },
  BracketLeft: { "*": "=" },
};

/** The US key a Shift press on a layout's own "+" key stands for, or `undefined`. */
function layoutShiftedBase(event: KeyboardEvent): string | undefined {
  return event.code ? LAYOUT_SHIFTED_ALIAS[event.code]?.[event.key] : undefined;
}

/**
 * Whether Shift was needed only to type "+" on a digit key, as on Swiss German
 * (Shift+1) or Hungarian (Shift+3) layouts (#6782). Ctrl+Shift+1 there is the
 * layout's Ctrl++, so it stands for the Ctrl+= text-size binding, not Shift+=.
 * A US "+" always comes from the Equal key, so US keys are unaffected.
 */
function shiftOnlyTypesPlus(event: KeyboardEvent): boolean {
  return event.shiftKey && event.key === "+" && /^Digit\d$/.test(event.code);
}

/**
 * How well an event matches a combo, so a precise match beats a loose one when
 * two bindings differ only by Shift (#6754): Ctrl+= (text size) and
 * Ctrl+Shift+= (interface size). Higher is better; `NONE` does not match.
 */
const MATCH = {
  NONE: 0,
  /** Shift ignored, or a layout alias: Ctrl+Shift+= ("+") for a Ctrl+= binding. */
  SHIFT_TOLERANT: 1,
  /** The produced character and every modifier match. */
  CHARACTER: 2,
  /** The physical key (letter/digit `event.code`) and every modifier match. */
  PHYSICAL: 3,
} as const;

/** Whether Ctrl, Alt and Meta are as the combo wants (Shift is checked apart). */
function nonShiftModifiersMatch(event: KeyboardEvent, combo: KeyCombo): boolean {
  return (
    !!combo.ctrl === event.ctrlKey && !!combo.alt === event.altKey && !!combo.meta === event.metaKey
  );
}

/** How well `event` matches `combo` — one of {@link MATCH}. */
function comboMatchQuality(event: KeyboardEvent, combo: KeyCombo): number {
  if (!nonShiftModifiersMatch(event, combo)) return MATCH.NONE;

  if (eventKeyMatches(event, combo.key)) {
    if (!!combo.shift !== event.shiftKey) return MATCH.NONE;
    return comboKeyToCode(combo.key) && event.code ? MATCH.PHYSICAL : MATCH.CHARACTER;
  }

  // A layout that needs Shift for "+" (Swiss Ctrl+Shift+1): that is its Ctrl++.
  if (shiftOnlyTypesPlus(event)) {
    return !combo.shift && combo.key === UNSHIFTED_LAYOUT_ALIAS["+"] ? MATCH.CHARACTER : MATCH.NONE;
  }

  // A Shift binding on a punctuation key: the event reports the shifted character.
  if (combo.shift && event.shiftKey && SHIFTED_PUNCT_TO_BASE[event.key] === combo.key) {
    return MATCH.CHARACTER;
  }

  // The same on a layout whose "+" key types another character with Shift
  // (German Ctrl+Shift++ types "*"): it stands for Shift+= (#6769).
  if (combo.shift && event.shiftKey && layoutShiftedBase(event) === combo.key) {
    return MATCH.CHARACTER;
  }

  // A binding without Shift still fires when the key needed Shift (Shift+=
  // types "+") or sits on its own key in another layout (German "+").
  if (!combo.shift) {
    const base = event.shiftKey ? SHIFT_KEY_TO_BASE[event.key] : UNSHIFTED_LAYOUT_ALIAS[event.key];
    if (base && base.toLowerCase() === combo.key.toLowerCase()) return MATCH.SHIFT_TOLERANT;
  }

  return MATCH.NONE;
}

/** Check if a KeyboardEvent matches a single KeyCombo. */
export function eventMatchesCombo(event: KeyboardEvent, combo: KeyCombo): boolean {
  return comboMatchQuality(event, combo) > MATCH.NONE;
}

/** Get the effective combo for an action (user override or platform default). */
export function getEffectiveCombo(action: string): KeyCombo | KeyCombo[] | null {
  const override = overrides.find((o) => o.action === action);
  if (override) return override.combo;

  const binding = DEFAULT_BINDINGS.find((b) => b.action === action);
  if (!binding) return null;

  return isMac() ? binding.macDefault : binding.winLinuxDefault;
}

/**
 * Whether the user changed an action's shortcut: it has an override whose
 * binding differs from the platform default (#5561). An explicit unbind counts
 * as changed. An override that equals the default does not, so the Keyboard
 * settings only offer "Reset to default" when a reset would change something.
 */
export function isActionCustomized(action: string): boolean {
  const override = overrides.find((o) => o.action === action);
  if (!override) return false;
  const binding = DEFAULT_BINDINGS.find((b) => b.action === action);
  if (!binding) return true;
  const platformDefault = isMac() ? binding.macDefault : binding.winLinuxDefault;
  if (!platformDefault) return !isUnboundCombo(override.combo);
  return serializeBinding(override.combo) !== serializeBinding(platformDefault);
}

/**
 * The alternate default combos of an action on the running platform (#5084).
 * Empty when the action has a user override: an override (including an
 * explicit unbind) replaces every default, so the user can drop an alternate
 * by rebinding the action to just its primary combo.
 */
export function getEffectiveAlternates(action: string): KeyCombo[] {
  if (overrides.some((o) => o.action === action)) return [];
  const binding = DEFAULT_BINDINGS.find((b) => b.action === action);
  if (!binding) return [];
  return (isMac() ? binding.macAlternates : binding.winLinuxAlternates) ?? [];
}

/**
 * Every effective binding of an action — the primary combo followed by its
 * alternates — or an empty list when the action is unbound or unknown.
 */
function getEffectiveBindings(action: string): Array<KeyCombo | KeyCombo[]> {
  const primary = getEffectiveCombo(action);
  if (!primary || isUnboundCombo(primary)) return [];
  return [primary, ...getEffectiveAlternates(action)];
}

/**
 * Every effective binding of `binding` under the override set `list` — the
 * same rule as {@link getEffectiveBindings}, for a set that is not (yet) the
 * active one, e.g. an import preview.
 */
function effectiveBindingsUnder(
  binding: KeyBinding,
  list: readonly KeybindingOverride[]
): Array<KeyCombo | KeyCombo[]> {
  const override = list.find((o) => o.action === binding.action);
  if (override) return isUnboundCombo(override.combo) ? [] : [override.combo];
  const mac = isMac();
  const primary = mac ? binding.macDefault : binding.winLinuxDefault;
  if (!primary || isUnboundCombo(primary)) return [];
  return [primary, ...((mac ? binding.macAlternates : binding.winLinuxAlternates) ?? [])];
}

/**
 * Display text listing every effective binding of an action, e.g.
 * `Cmd+P / Cmd+Shift+P` (#5084), or `null` when it is unbound. Used by the
 * shortcuts overlay and Settings so alternate defaults are discoverable.
 */
export function formatActionBindings(action: string, mac: boolean = isMac()): string | null {
  const bindings = getEffectiveBindings(action);
  if (bindings.length === 0) return null;
  return bindings.map((b) => formatBindingForDisplay(b, mac)).join(" / ");
}

/**
 * Find which action matches a keyboard event (single-combo bindings only).
 * The best match wins (see {@link MATCH}): an exact Ctrl+Shift+= binding beats
 * a Ctrl+= binding that tolerates Shift, and on a German layout the physical
 * Ctrl+Shift+0 beats the "=" it types. Equal matches go to the first declared.
 * For chord support, use processKeyEvent() instead.
 */
export function findMatchingAction(event: KeyboardEvent): string | null {
  let best: string | null = null;
  let bestQuality: number = MATCH.NONE;
  for (const binding of DEFAULT_BINDINGS) {
    // Matched by their own view only (#8666): a terminal keeps their keys.
    if (firesOnlyInItsOwnView(binding.scope ?? "global")) continue;
    const quality = singleBindingMatchQuality(event, binding.action);
    if (quality > bestQuality) {
      best = binding.action;
      bestQuality = quality;
    }
  }
  return best;
}

/**
 * Whether `event` matches one of `action`'s effective single-combo bindings —
 * its primary combo (user override or platform default) or an alternate.
 * Chord, unbound and modifier-only bindings never match.
 */
export function eventMatchesSingleBinding(event: KeyboardEvent, action: string): boolean {
  return singleBindingMatchQuality(event, action) > MATCH.NONE;
}

/** The best {@link MATCH} of `event` against `action`'s single-combo bindings. */
function singleBindingMatchQuality(event: KeyboardEvent, action: string): number {
  const combo = getEffectiveCombo(action);
  if (!combo) return MATCH.NONE;

  // Skip actions the user explicitly unbound: they must not fire, and must
  // not fall back to their platform default.
  if (isUnboundCombo(combo)) return MATCH.NONE;

  // Skip chord bindings (arrays with >1 combo)
  if (Array.isArray(combo) && combo.length > 1) return MATCH.NONE;

  // Modifier-only chords (the remote-desktop release chord) are read
  // directly by their owner, never matched as app shortcuts.
  if (isModifierOnlyCombo(combo)) return MATCH.NONE;

  const single = Array.isArray(combo) ? combo[0] : combo;
  return Math.max(
    ...[single, ...getEffectiveAlternates(action)].map((c) => comboMatchQuality(event, c))
  );
}

/** Check if a keyboard event matches any application shortcut (non-terminal). */
export function isAppShortcut(event: KeyboardEvent): boolean {
  return findMatchingAction(event) !== null;
}

/**
 * The interface size defaults before #6754, per action: `[macOS, Win/Linux]`.
 * The plain keys now belong to the terminal text size.
 */
const LEGACY_INTERFACE_SIZE_DEFAULTS: Record<string, [KeyCombo, KeyCombo]> = {
  "zoom-in": [
    { key: "=", meta: true },
    { key: "=", ctrl: true },
  ],
  "zoom-out": [
    { key: "-", meta: true },
    { key: "-", ctrl: true },
  ],
  "zoom-reset": [
    { key: "0", meta: true },
    { key: "0", ctrl: true },
  ],
};

/**
 * Whether a stored override only repeats an interface size default from before
 * #6754. It is dropped on load so the action takes its new Shift default and
 * the plain key reaches the terminal text size; a key the user chose is kept.
 */
function isStaleInterfaceSizeOverride(action: string, combo: KeyCombo | KeyCombo[]): boolean {
  const legacy = LEGACY_INTERFACE_SIZE_DEFAULTS[action];
  if (!legacy || Array.isArray(combo)) return false;
  return combosEqual(combo, isMac() ? legacy[0] : legacy[1]);
}

/**
 * Why {@link setOverrides} would drop the override `combo` for `action`, or
 * `null` when it is kept (#8911): `"unusable"` for a modifier-only action given
 * a chord that would trap the user, `"old-default"` for an interface size key
 * from before #6754. An import preview skips such an entry and says why,
 * rather than counting it.
 */
export function overrideRejection(
  action: string,
  combo: KeyCombo | KeyCombo[]
): "unusable" | "old-default" | null {
  if (!isAcceptableOverride(action, combo)) return "unusable";
  if (isStaleInterfaceSizeOverride(action, combo)) return "old-default";
  return null;
}

/** Set user overrides from persisted settings. */
export function setOverrides(entries: KeybindingOverrideEntry[]): void {
  overrides = entries
    .map((e) => ({ action: e.action, combo: parseBinding(e.key) }))
    .filter((o) => isAcceptableOverride(o.action, o.combo))
    .filter((o) => !isStaleInterfaceSizeOverride(o.action, o.combo));
}

/**
 * Whether `combo` may be stored as an override for `action`. A modifier-only
 * action (the remote-desktop release chord, #4524) only accepts a valid
 * modifier-only chord: unbinding it, a single modifier, or a key combo would
 * leave the canvas without a keyboard escape, so such an override is dropped
 * and the action keeps its default.
 */
function isAcceptableOverride(action: string, combo: KeyCombo | KeyCombo[]): boolean {
  if (!isModifierOnlyAction(action)) return true;
  return isValidModifierOnlyCombo(combo);
}

/** Whether `action` is bound to a modifier-only chord (see {@link KeyBinding.modifierOnly}). */
export function isModifierOnlyAction(action: string): boolean {
  return DEFAULT_BINDINGS.find((b) => b.action === action)?.modifierOnly === true;
}

/** Get the current overrides as serialized entries. */
export function getOverrides(): KeybindingOverrideEntry[] {
  return overrides.map((o) => ({
    action: o.action,
    key: serializeBinding(o.combo),
  }));
}

/** Clear all overrides (reset to defaults). */
export function clearOverrides(): void {
  overrides = [];
  notifyOverridesReplaced();
}

/**
 * Replace the whole override set from outside a view (the Undo of a settings
 * reset, #9433), and tell a listing view, like {@link clearOverrides}.
 */
export function replaceOverrides(entries: KeybindingOverrideEntry[]): void {
  setOverrides(entries);
  notifyOverridesReplaced();
}

const overridesReplacedListeners = new Set<() => void>();

/**
 * Be told when the whole override set is replaced from outside a view (a
 * settings reset, #7138), so a view listing the bindings re-renders. Returns an
 * unsubscribe.
 */
export function onOverridesReplaced(listener: () => void): () => void {
  overridesReplacedListeners.add(listener);
  return () => {
    overridesReplacedListeners.delete(listener);
  };
}

function notifyOverridesReplaced(): void {
  for (const listener of overridesReplacedListeners) listener();
}

/** Set a single override for an action. Pass null combo to remove the override. */
export function setOverride(action: string, combo: KeyCombo | KeyCombo[] | null): void {
  overrides = overrides.filter((o) => o.action !== action);
  // An unusable combo for a modifier-only action resets it to its default
  // rather than storing a chord that would trap the user (#4524).
  if (combo !== null && isAcceptableOverride(action, combo)) {
    overrides.push({ action, combo });
  }
}

/**
 * Explicitly unbind an action so it has no shortcut. Stored as an override (not
 * a removal) so the action stays cleared and does not revert to its platform
 * default. Reset-to-default (via {@link setOverride} with `null`) restores it.
 * A modifier-only action (the release chord) cannot be unbound; it resets.
 */
export function unbindAction(action: string): void {
  setOverride(action, { ...UNBOUND_COMBO });
}

/**
 * Check for conflicts: returns the action that already uses the given binding,
 * or null if no conflict exists. Accepts either a single {@link KeyCombo} or a
 * chord sequence (`KeyCombo[]`), so a chord recorded in Settings is validated the
 * same way a single combo is.
 */
export function checkConflict(
  candidate: KeyCombo | KeyCombo[],
  excludeAction?: string
): string | null {
  const candidateSeq = normalizeSequence(candidate);
  if (candidateSeq.length === 0) return null;

  const candidateScope = excludeAction ? getActionScope(excludeAction) : null;
  for (const binding of DEFAULT_BINDINGS) {
    if (binding.action === excludeAction) continue;
    // A file editor key may also be a terminal's: one never sees the other's (#8666).
    if (candidateScope && scopesAreDisjoint(candidateScope, binding.scope ?? "global")) continue;

    const collides = getEffectiveBindings(binding.action).some((effective) =>
      bindingsCollide(candidateSeq, normalizeSequence(effective))
    );
    if (collides) return binding.action;
  }
  return null;
}

/**
 * The default bindings `action` would get back from "Reset to default" that
 * another action already holds (#8910): the first such binding and its holder,
 * or `null` when the reset is free. Checked like a recording, with
 * {@link checkConflict}, so a reset never leaves two actions on one key.
 */
export function checkResetConflict(
  action: string
): { combo: KeyCombo | KeyCombo[]; other: string } | null {
  const binding = DEFAULT_BINDINGS.find((b) => b.action === action);
  if (!binding) return null;
  for (const combo of effectiveBindingsUnder(binding, [])) {
    const other = checkConflict(combo, action);
    if (other) return { combo, other };
  }
  return null;
}

/** The actions that answer to the same key as one action (#8910). */
export interface KeybindingCollision {
  /** The other actions it shares a key with, in declaration order. */
  others: string[];
  /**
   * The one of them that runs: the first declared, as in
   * {@link findMatchingAction}. The others never fire on that key.
   */
  winner: string;
}

/**
 * Every action whose effective key collides with another action's in an
 * overlapping scope (#8910), keyed by action. Reset to default, a new default
 * from an update or an import can each bring a collision in without a
 * recording, so Settings marks them from this. Pass `entries` to check an
 * override set that is not the active one (an import preview); by default the
 * active overrides are used. The rule is {@link checkConflict}'s: a file
 * editor key may also be a terminal's.
 */
export function findKeybindingCollisions(
  entries?: readonly KeybindingOverrideEntry[]
): Map<string, KeybindingCollision> {
  const list: readonly KeybindingOverride[] = entries
    ? entries
        .map((e) => ({ action: e.action, combo: parseBinding(e.key) }))
        .filter((o) => isAcceptableOverride(o.action, o.combo))
        .filter((o) => !isStaleInterfaceSizeOverride(o.action, o.combo))
    : overrides;
  const effective = DEFAULT_BINDINGS.map((binding) => ({
    action: binding.action,
    scope: binding.scope ?? "global",
    sequences: effectiveBindingsUnder(binding, list).map(normalizeSequence),
  }));
  const result = new Map<string, KeybindingCollision>();
  for (const a of effective) {
    const others = effective
      .filter(
        (b) =>
          b !== a &&
          !scopesAreDisjoint(a.scope, b.scope) &&
          a.sequences.some((x) => b.sequences.some((y) => bindingsCollide(x, y)))
      )
      .map((b) => b.action);
    if (others.length === 0) continue;
    // Declaration order: the first of the colliding actions wins a key press.
    const first = effective.find((b) => b === a || others.includes(b.action));
    result.set(a.action, { others, winner: first?.action ?? a.action });
  }
  return result;
}

/**
 * Take `candidate` away from `action` so another action can use it (the
 * "Reassign" resolution of a recording conflict, #5842). Every effective
 * binding of `action` that collides with `candidate` is dropped; the first
 * remaining one becomes its override, or the action is unbound when none is
 * left. An override holds a single binding, so other alternates are dropped
 * with it — the same rule as any other rebind (see {@link getEffectiveAlternates}).
 */
export function releaseBindingFrom(action: string, candidate: KeyCombo | KeyCombo[]): void {
  const candidateSeq = normalizeSequence(candidate);
  const kept = getEffectiveBindings(action).filter(
    (binding) => !bindingsCollide(candidateSeq, normalizeSequence(binding))
  );
  if (kept.length === 0) unbindAction(action);
  else setOverride(action, kept[0]);
}

/**
 * Give `action` the binding `combo`, taking it from every action that holds it
 * (#8911): the "take it" choice for an import conflict, released the same way
 * as a recording's Reassign ({@link releaseBindingFrom}). Bounded by the
 * number of actions, so it always terminates.
 */
export function takeBinding(action: string, combo: KeyCombo | KeyCombo[]): void {
  let owner = checkConflict(combo, action);
  for (let left = DEFAULT_BINDINGS.length; owner && left > 0; left--) {
    releaseBindingFrom(owner, combo);
    owner = checkConflict(combo, action);
  }
  setOverride(action, combo);
}

/** The platform default binding of `action`, or `null` when it ships unbound. */
export function getDefaultCombo(action: string): KeyCombo | KeyCombo[] | null {
  const binding = DEFAULT_BINDINGS.find((b) => b.action === action);
  if (!binding) return null;
  return isMac() ? binding.macDefault : binding.winLinuxDefault;
}

/** Normalize a binding to a combo sequence (single combos become a length-1 array). */
function normalizeSequence(binding: KeyCombo | KeyCombo[]): KeyCombo[] {
  return Array.isArray(binding) ? binding : [binding];
}

/**
 * Whether two bindings collide. Two chords collide only when their full
 * sequences are identical (a shared leader with a different second combo is
 * fine — both coexist). Otherwise — at least one side is a single combo — they
 * collide when their leading combos match, because a single combo equal to a
 * chord's leader is swallowed by chord mode before it can fire (see
 * {@link processKeyEvent}).
 */
function bindingsCollide(a: KeyCombo[], b: KeyCombo[]): boolean {
  if (a.length >= 2 && b.length >= 2) {
    return combosEqual(a[0], b[0]) && combosEqual(a[1], b[1]);
  }
  return combosEqual(a[0], b[0]);
}

/** Check if two combos are equal. */
function combosEqual(a: KeyCombo, b: KeyCombo): boolean {
  return (
    a.key.toLowerCase() === b.key.toLowerCase() &&
    !!a.ctrl === !!b.ctrl &&
    !!a.shift === !!b.shift &&
    !!a.alt === !!b.alt &&
    !!a.meta === !!b.meta
  );
}

/** Get all default bindings (for display in overlay/settings). */
export function getDefaultBindings(): KeyBinding[] {
  return DEFAULT_BINDINGS;
}

/**
 * Get the human-readable accelerator string for an action (e.g. `"Cmd+,"` or
 * `"F1"`), reflecting the effective binding — user override or platform default.
 * Returns `null` when the action has no binding. This is the single source of
 * truth for rendering accelerators inline (e.g. on menu rows), so it stays in
 * sync with what the shortcuts overlay displays.
 */
export function getActionAccelerator(action: string): string | null {
  const combo = getEffectiveCombo(action);
  if (!combo) return null;
  const primary = formatBindingForDisplay(combo);
  if (isUnboundCombo(combo)) return primary;
  const mac = isMac();
  const needsFn = mac && bindingNeedsFn(combo);
  if (isLayoutSafeBinding(combo) && !needsFn) return primary;
  // The primary key needs Option/AltGr or is a dead key on some layouts, and
  // the layout can't be read here (#9410): name the alternate every layout can
  // press too, e.g. "Ctrl+Shift+` / Alt+Shift+N". An F-key needs fn on a Mac
  // keyboard (#9411), so there the alternate also avoids F-keys.
  const safe = getEffectiveAlternates(action).find(
    (c) => isLayoutSafeCombo(c) && !(mac && isFunctionKey(c.key))
  );
  return safe ? `${primary} / ${formatComboForDisplay(safe)}` : primary;
}

/** Whether `key` is a function key, `F1` to `F24`. */
export function isFunctionKey(key: string): boolean {
  return /^F([1-9]|1\d|2[0-4])$/.test(key);
}

/**
 * Whether pressing `binding` on a Mac keyboard takes fn (#9411): a step of it
 * is a function key, which the top row sends as a media key (brightness, Do
 * Not Disturb, …) unless fn is held or the user switched that off in System
 * Settings. The app can't read that setting.
 */
export function bindingNeedsFn(binding: KeyCombo | KeyCombo[]): boolean {
  return normalizeSequence(binding).some((c) => isFunctionKey(c.key));
}

/**
 * The key to name for `action` where only one fits, e.g. the terminal leave
 * chip (#9411), with whether it takes fn. On macOS the first effective binding
 * that is no F-key wins ("Cmd+Esc" over "Cmd+F6"); otherwise, and on
 * Windows/Linux, the primary. `null` when the action is unbound.
 */
export function getFnFreeAccelerator(
  action: string,
  mac: boolean = isMac()
): { text: string; needsFn: boolean } | null {
  const bindings = getEffectiveBindings(action);
  if (bindings.length === 0) return null;
  const chosen = (mac && bindings.find((b) => !bindingNeedsFn(b))) || bindings[0];
  return { text: formatBindingForDisplay(chosen, mac), needsFn: mac && bindingNeedsFn(chosen) };
}

/**
 * A note for an action with a function key on macOS (#9411): "hold fn for F6
 * on a laptop keyboard", naming the first F-key among its effective bindings.
 * `null` on Windows/Linux, where F-keys mostly reach apps directly, and for an
 * action with no F-key.
 */
export function fnKeyNote(action: string, mac: boolean = isMac()): string | null {
  if (!mac) return null;
  for (const b of getEffectiveBindings(action)) {
    const fkey = normalizeSequence(b).find((c) => isFunctionKey(c.key));
    if (fkey) return `hold fn for ${fkey.key} on a laptop keyboard`;
  }
  return null;
}

/**
 * Punctuation a binding may use and still be typed without Option/AltGr on US,
 * German and French keyboards, on macOS and on Windows/Linux (#9410). Shift is
 * allowed: German types "=" as Shift+0, which the matcher accepts. Left out:
 * dead keys ("`", "^", "~") and keys behind Option/AltGr there ("\", "[",
 * "]", "{", "}", "|", "@", "#").
 */
export const LAYOUT_SAFE_PUNCTUATION: ReadonlySet<string> = new Set([
  ",",
  ".",
  "-",
  "_",
  "=",
  "+",
  ";",
  ":",
  "!",
  "?",
  "'",
  '"',
  "(",
  ")",
  "*",
  "/",
  "%",
  "&",
  "$",
  "<",
  ">",
]);

/**
 * Punctuation French keyboards type unshifted on the digit row, where Shift
 * types the digit instead (#9415): Alt+Shift+- reports "6" on AZERTY.
 */
const SHIFT_TYPES_DIGIT: ReadonlySet<string> = new Set(["&", '"', "'", "(", "-", "_"]);

/**
 * Whether a combo can be pressed on US, German and French keyboards alike
 * (#9410): its key is a letter or digit (matched by physical key), a named key
 * (`Tab`, `F1`, `PageDown`, …) or {@link LAYOUT_SAFE_PUNCTUATION} — but not
 * with Shift on a French digit-row key (#9415). A modifier-only chord has no
 * key and is always safe.
 */
export function isLayoutSafeCombo(combo: KeyCombo): boolean {
  const { key } = combo;
  if (key.length !== 1) return true;
  if (combo.shift && SHIFT_TYPES_DIGIT.has(key)) return false;
  return /^[a-z0-9]$/i.test(key) || LAYOUT_SAFE_PUNCTUATION.has(key);
}

/** {@link isLayoutSafeCombo} for a combo or every step of a chord. */
export function isLayoutSafeBinding(binding: KeyCombo | KeyCombo[]): boolean {
  return Array.isArray(binding) ? binding.every(isLayoutSafeCombo) : isLayoutSafeCombo(binding);
}

/**
 * A note for an action bound to a plain `=` combo, e.g. the terminal text size
 * (#9410): "also Cmd++ on keyboards with their own + key". On German and other layouts
 * "=" needs Shift, and pressing Cmd+Shift+0 as written resets the interface
 * size instead; the layout's own "+" key is the one that works there (#6754).
 * `null` for every other action.
 */
export function plusKeyNote(action: string, mac: boolean = isMac()): string | null {
  const plain = getEffectiveBindings(action).find(
    (b): b is KeyCombo => !Array.isArray(b) && b.key === "=" && !b.shift
  );
  if (!plain || comboModifierCount(plain) === 0) return null;
  return `also ${formatComboForDisplay({ ...plain, key: "+" }, mac)} on keyboards with their own + key`;
}

/**
 * Append an action's effective accelerator to a tooltip/label, e.g.
 * `"Toggle Sidebar (Ctrl+Shift+B)"` (#4374). The hint follows the platform
 * default and any user override via {@link getActionAccelerator}; when the
 * action is unbound or unknown the bare label is returned, without a
 * parenthetical. Use this instead of hand-building a shortcut string.
 */
export function withActionAccelerator(label: string, action: string): string {
  const accelerator = getActionAccelerator(action);
  return accelerator ? `${label} (${accelerator})` : label;
}

/**
 * Render a primary-modifier shortcut that is not a configurable app action —
 * e.g. Monaco's built-in `CtrlCmd+S` save — as `Cmd+S` on macOS and `Ctrl+S`
 * elsewhere, in the same format as {@link getActionAccelerator} (#4374).
 */
export function modKeyAccelerator(key: string): string {
  return formatComboForDisplay(isMac() ? { key, meta: true } : { key, ctrl: true });
}

/**
 * Whether actions of `scope` are matched only by the view that owns them, never
 * by the global shortcut engine or a terminal's key router: the remote-desktop
 * canvas (#4524), a focused file browser or transfer pane (#5540) and a focused
 * file editor (#8666). Their keys therefore never leave a terminal program.
 */
export function firesOnlyInItsOwnView(scope: ShortcutScope): boolean {
  return scope === "remote-desktop" || scope === "file-browser" || scope === "editor";
}

/**
 * Whether two actions can never answer to the same key press, because each
 * fires only in a surface the other never does: a focused file editor and a
 * terminal, file browser or remote desktop (#8666). Such actions may share a
 * key, as Find in file and Find in terminal share Cmd+F.
 */
export function scopesAreDisjoint(a: ShortcutScope, b: ShortcutScope): boolean {
  const ELSEWHERE: ReadonlySet<ShortcutScope> = new Set([
    "terminal",
    "file-browser",
    "remote-desktop",
  ]);
  return (a === "editor" && ELSEWHERE.has(b)) || (b === "editor" && ELSEWHERE.has(a));
}

/**
 * Get the scope of an action — where it is allowed to fire relative to the
 * active tab. Unknown or unannotated actions default to `"global"` so existing
 * behavior is preserved.
 */
export function getActionScope(action: string): ShortcutScope {
  return DEFAULT_BINDINGS.find((b) => b.action === action)?.scope ?? "global";
}

// --- Chord state machine ---

const CHORD_TIMEOUT_MS = 1500;

/** Pending first combo of a chord sequence, or null if not in chord mode. */
let pendingChordCombo: KeyCombo | null = null;
let chordTimerId: ReturnType<typeof setTimeout> | null = null;
let chordStateCallback: ((pending: string | null) => void) | null = null;

/** Register a callback that is invoked when chord pending state changes. */
export function onChordStateChange(cb: (pending: string | null) => void): void {
  chordStateCallback = cb;
}

/** Cancel any pending chord sequence. */
export function cancelChord(): void {
  if (chordTimerId !== null) {
    clock.clearTimeout(chordTimerId);
    chordTimerId = null;
  }
  pendingChordCombo = null;
  chordStateCallback?.(null);
}

/**
 * Process a keyboard event through the chord-aware state machine.
 * Returns the matched action name, or null if no match.
 *
 * - If no chord is pending, first checks single-combo bindings.
 *   If the event matches the first combo of a chord binding, enters chord mode.
 * - If a chord is pending, checks if the event completes any chord binding.
 *   If not, cancels the chord and falls through to single-combo matching.
 */
export function processKeyEvent(event: KeyboardEvent): string | null {
  // If chord pending, try to complete it
  if (pendingChordCombo !== null) {
    const first = pendingChordCombo;
    cancelChord();

    for (const binding of DEFAULT_BINDINGS) {
      const combo = getEffectiveCombo(binding.action);
      if (!combo || !Array.isArray(combo) || combo.length < 2) continue;

      if (combosEqual(first, combo[0]) && eventMatchesCombo(event, combo[1])) {
        return binding.action;
      }
    }

    // Chord didn't complete — fall through to single-combo matching
    return findMatchingAction(event);
  }

  // Check if event starts a chord
  for (const binding of DEFAULT_BINDINGS) {
    const combo = getEffectiveCombo(binding.action);
    if (!combo || !Array.isArray(combo) || combo.length < 2) continue;

    if (eventMatchesCombo(event, combo[0])) {
      pendingChordCombo = combo[0];
      chordStateCallback?.(formatComboForDisplay(combo[0]));

      chordTimerId = clock.setTimeout(() => {
        cancelChord();
      }, CHORD_TIMEOUT_MS);

      return "chord-pending";
    }
  }

  // Regular single-combo matching
  return findMatchingAction(event);
}

/** Check if a chord is currently pending (for testing). */
export function isChordPending(): boolean {
  return pendingChordCombo !== null;
}

// --- Terminal pass-through ---

/**
 * Physical `event.code` values for the punctuation keys that carry a shell
 * control character under Ctrl — matched by physical position so they stay
 * reserved regardless of the character the active layout maps them to.
 */
const RESERVED_CTRL_PUNCT_CODES = new Set(["Backslash", "BracketLeft", "BracketRight"]);

/**
 * Whether the event's physical key is a Latin letter position (`KeyA`…`KeyZ`).
 *
 * Uses the layout-independent `event.code` so a shell control combo fires on the
 * same physical key on a non-US/non-Latin layout, where the produced
 * `event.key` is not `[a-zA-Z]` (Cyrillic, Greek, AZERTY, AltGr layers, …). Falls
 * back to a single-char `[a-zA-Z]` `event.key` only when `event.code` is empty —
 * e.g. synthetic test events or rare environments that supply no code. That
 * fallback cannot reintroduce the layout bug: a real non-US layout always
 * populates `event.code`, so `key` is consulted only when there is no `code` to
 * trust.
 */
function eventIsLetterKey(event: KeyboardEvent): boolean {
  if (event.code) return /^Key[A-Z]$/.test(event.code);
  return event.key.length === 1 && /^[a-zA-Z]$/.test(event.key);
}

/**
 * Whether the event is one of the Ctrl-reserved punctuation keys (`\`, `[`, `]`),
 * matched by physical `event.code` with the same `event.key` fallback and
 * rationale as {@link eventIsLetterKey}.
 */
function eventIsReservedCtrlPunct(event: KeyboardEvent): boolean {
  // The German "+" key sits where US has "]" (code BracketRight). Ctrl++ there
  // is the terminal text size key, not the Ctrl+] escape (#6754).
  if (event.key === "+") return false;
  if (event.code) return RESERVED_CTRL_PUNCT_CODES.has(event.code);
  return event.key === "\\" || event.key === "[" || event.key === "]";
}

/**
 * Whether a key event should be passed through to the focused terminal instead
 * of being matched as an application shortcut. This protects shell/readline,
 * tmux, vim, and SSH-to-remote workflows from accidental interception when a
 * user (or a custom override) binds an action to a key the shell already owns.
 *
 * Covered:
 * - `Ctrl+<single letter>` — readline / emacs / tmux / vim ranges
 * - `Ctrl+\` (SIGQUIT), `Ctrl+[` (Esc), `Ctrl+]` (telnet/screen escape)
 * - `Alt+<single letter>` — readline word-motion commands (Alt+b, Alt+f, …)
 *
 * Combos are detected by *physical* key (`event.code`) rather than the produced
 * character (`event.key`), because the reserved shell control chars are tied to
 * physical key position. Matching `event.key` broke these on non-US/non-Latin
 * layouts, where the physical "A" key produces a non-`[a-zA-Z]` character
 * (I18N: see #3009).
 *
 * Not covered: combos that include Shift, Meta/Cmd, or Tab/Arrow keys, since
 * those do not collide with the standard shell key map.
 */
export function isShellReservedKey(event: KeyboardEvent): boolean {
  if (event.metaKey) return false;
  if (event.shiftKey) return false;

  if (event.ctrlKey && !event.altKey) {
    return eventIsLetterKey(event) || eventIsReservedCtrlPunct(event);
  }

  if (event.altKey && !event.ctrlKey) {
    return eventIsLetterKey(event);
  }

  return false;
}

/**
 * Whether `combo` is a key {@link isShellReservedKey} hands to a focused
 * terminal while pass-through is on (#8909): Ctrl+letter, Ctrl+\ [ ] or
 * Alt+letter, without Shift or Cmd. Read from a recorded or stored combo,
 * whose letter is the physical key (see `recordedKeyFromEvent`).
 */
export function isShellReservedCombo(combo: KeyCombo): boolean {
  if (combo.meta || combo.shift) return false;
  const letter = /^[a-z]$/i.test(combo.key);
  if (combo.ctrl && !combo.alt) return letter || ["\\", "[", "]"].includes(combo.key);
  if (combo.alt && !combo.ctrl) return letter;
  return false;
}

/**
 * Whether `binding` of `action` never fires while a terminal has the focus,
 * because pass-through hands one of its keys to the shell there (#8909).
 * Actions that never fire in a terminal (a file editor's, a file browser's,
 * the remote desktop's) or that yield their key to it on purpose are not
 * affected: the key was never meant to work there.
 */
export function staysWithShell(action: string, binding: KeyCombo | KeyCombo[]): boolean {
  const scope = getActionScope(action);
  if (scope === "yields-to-terminal" || firesOnlyInItsOwnView(scope)) return false;
  if (isUnboundCombo(binding)) return false;
  return normalizeSequence(binding).some(isShellReservedCombo);
}

/**
 * Whether one of `action`'s effective bindings, alternates included, stays
 * with the shell while a terminal has the focus (#8909): see
 * {@link staysWithShell}. Settings marks such a row while pass-through is on.
 */
export function actionStaysWithShell(action: string): boolean {
  return getEffectiveBindings(action).some((binding) => staysWithShell(action, binding));
}

/**
 * `binding` with Shift added to each key the shell keeps (#8909), so it also
 * works while a terminal has the focus: Ctrl+R becomes Ctrl+Shift+R. A letter
 * is written upper case, as a recorded Shift+letter is.
 */
export function withShiftForTerminal(binding: KeyCombo | KeyCombo[]): KeyCombo | KeyCombo[] {
  const shifted = (combo: KeyCombo): KeyCombo =>
    isShellReservedCombo(combo)
      ? {
          ...combo,
          key: /^[a-z]$/i.test(combo.key) ? combo.key.toUpperCase() : combo.key,
          shift: true,
        }
      : combo;
  return Array.isArray(binding) ? binding.map(shifted) : shifted(binding);
}

/**
 * Whether the given keyboard event originated from a focused xterm instance.
 * Used together with `isShellReservedKey` to decide whether to pass the key
 * through to the terminal instead of dispatching an application shortcut.
 */
export function isEventFromTerminal(event: KeyboardEvent): boolean {
  const target = event.target as Element | null;
  if (target && typeof target.closest === "function") {
    if (target.closest(".xterm")) return true;
  }
  const active = typeof document !== "undefined" ? document.activeElement : null;
  if (active && typeof active.closest === "function") {
    return !!active.closest(".xterm");
  }
  return false;
}
