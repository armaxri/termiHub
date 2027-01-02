import { t } from "@/i18n/catalog";
import { EXPERIMENTAL_SETTING_HINT, EXPERIMENTAL_SETTING_LABEL } from "@/utils/experimentalSetting";

export type SettingsCategory =
  | "general"
  | "connection-defaults"
  | "appearance"
  | "terminal"
  | "serial"
  | "accessibility"
  | "shell-integration"
  | "keyboard"
  | "sessions"
  | "safety-prompts"
  | "x-server"
  | "security"
  | "trusted-hosts"
  | "external-files"
  | "monitoring"
  | "editor"
  | "plugins"
  | "backup"
  | "import"
  | "schedules"
  | "local-programs"
  | "portable"
  | "updates";

export interface CategoryDefinition {
  id: SettingsCategory;
  label: string;
}

export interface SettingDefinition {
  id: string;
  label: string;
  description: string;
  category: SettingsCategory;
  keywords: string[];
  /**
   * Only searchable while experimental features are enabled, because the
   * setting belongs to a gated connection type (e.g. RDP, #5365).
   */
  experimental?: boolean;
}

/**
 * A heading in the Settings navigation (#5561). Nineteen flat categories did not
 * fit a 1280×800 window and gave rare pages the weight of General, so the nav
 * groups them; a `collapsible` group starts folded and opens on demand (and on
 * its own when one of its categories is active or matches a search).
 */
export interface CategoryGroupDefinition {
  id: string;
  label: string;
  categories: SettingsCategory[];
  collapsible?: boolean;
}

/**
 * Navigation groups, in display order. Every category belongs to exactly one.
 *
 * Grouped by the object a setting is about (#5860, decision A): what a
 * connection starts with and shows sits under Connections, schedules under
 * Automation, data that leaves the app under Security and data; only the X
 * server and portable mode are Advanced. Category ids never change, so every
 * deep link (`openSettingsTab({ category })`) still lands.
 *
 * Security is split by what the user is doing (#6677): Passwords keeps the
 * `security` id, the trust lists have their own page, and the switch that lets
 * automations run local programs sits under Automation beside Schedules.
 */
export const CATEGORY_GROUPS: CategoryGroupDefinition[] = [
  {
    id: "general",
    label: "General",
    categories: [
      "general",
      "appearance",
      "accessibility",
      "keyboard",
      "shell-integration",
      "plugins",
      "updates",
    ],
  },
  { id: "terminal", label: "Terminal", categories: ["terminal", "sessions", "editor"] },
  {
    id: "connections",
    label: "Connections",
    categories: ["connection-defaults", "serial", "monitoring", "external-files"],
  },
  { id: "automation", label: "Automation", categories: ["schedules", "local-programs"] },
  {
    id: "security",
    label: "Security and data",
    categories: ["security", "trusted-hosts", "safety-prompts", "backup", "import"],
  },
  {
    id: "advanced",
    label: "Advanced",
    categories: ["x-server", "portable"],
    collapsible: true,
  },
];

/**
 * Every category in navigation order (group by group), so search results follow
 * the nav. Kept a literal: the system-test testid catalog reads its ids
 * (`tests/system/testid-templates.json`). `SettingsNav.groups.test.tsx` checks
 * it lists exactly the {@link CATEGORY_GROUPS} categories, in their order.
 */
export const CATEGORIES: CategoryDefinition[] = [
  { id: "general", label: "General" },
  { id: "appearance", label: "Appearance" },
  { id: "accessibility", label: "Accessibility" },
  { id: "keyboard", label: "Keyboard" },
  { id: "shell-integration", label: "Open in termiHub" },
  { id: "plugins", label: "Plugins" },
  { id: "updates", label: "Updates" },
  { id: "terminal", label: "Terminal" },
  { id: "sessions", label: "Sessions" },
  { id: "editor", label: "Editor" },
  { id: "connection-defaults", label: "Connection defaults" },
  { id: "serial", label: "Serial" },
  { id: "monitoring", label: "Monitoring" },
  { id: "external-files", label: "External files" },
  { id: "schedules", label: "Schedules" },
  { id: "local-programs", label: "Local programs" },
  // Keeps the `security` id so every existing deep link still lands (#6677).
  { id: "security", label: "Passwords" },
  { id: "trusted-hosts", label: "Trusted hosts" },
  { id: "safety-prompts", label: "Safety prompts" },
  { id: "backup", label: "Backup & restore" },
  { id: "import", label: "Import & migration" },
  { id: "x-server", label: "X server" },
  { id: "portable", label: "Portable mode" },
];

/**
 * The Settings search index. Search is driven entirely by this list: a category
 * is mounted in search mode only when one of its entries matches, and a gated
 * panel shows a field only when that field's id is matched. To make a new
 * settings section searchable, give its category an entry here (and render it
 * from `SETTINGS_SECTIONS` in `SettingsPanel`); `settingsRegistryCoverage.test.ts`
 * fails if a navigable category or a `show()`-gated field has no entry.
 */
export const SETTINGS_REGISTRY: SettingDefinition[] = [
  {
    id: "defaultUser",
    label: "Default user",
    description: "Default username for new SSH connections",
    category: "connection-defaults",
    keywords: [
      // Under General until #5860.
      "general",
      "connections",
      "connection defaults",
      "new connection",
      "username",
      "ssh",
      "login",
    ],
  },
  {
    id: "defaultSshKeyPath",
    label: "Default SSH key path",
    description: "Default private key path for SSH key authentication",
    category: "connection-defaults",
    keywords: [
      // Under General until #5860.
      "general",
      "connections",
      "connection defaults",
      "new connection",
      "key",
      "ssh",
      "identity",
      "private key",
      "authentication",
    ],
  },
  {
    id: "defaultShell",
    label: "Default shell",
    description: "Default shell for new local terminal sessions",
    category: "general",
    keywords: [
      "shell",
      "bash",
      "zsh",
      "powershell",
      "terminal",
      // "Other shell…" (#7896).
      "custom shell",
      "shell path",
      "other shell",
      "tcsh",
      "ksh",
    ],
  },
  {
    id: "newTerminalStartFolder",
    label: "New terminal starts in",
    description:
      "Where a new local terminal starts: the home folder or the current terminal's folder",
    category: "general",
    keywords: [
      "new terminal",
      "start",
      "starting directory",
      "working directory",
      "cwd",
      "folder",
      "home",
      "current folder",
      "same folder",
      "new tab",
    ],
  },
  {
    id: "defaultX11Forwarding",
    label: "X11 forwarding by default",
    description: "Pre-enable X11 forwarding for new SSH connections",
    category: "connection-defaults",
    keywords: [
      // Under General until #5860.
      "general",
      "connections",
      "connection defaults",
      "new connection",

      "ssh",
      "defaults",
      "x11",
      "x server",
      "forwarding",
      "display",
      "gui",
      "new connection",
    ],
  },
  {
    id: "fileBrowser",
    label: "File browser",
    description: "Show the file browser for SSH connections",
    category: "connection-defaults",
    // "advanced" / "external" keep the pre-#5786 home (External files ▸ Advanced) findable.
    keywords: [
      // Under General until #5860.
      "general",
      "connections",
      "connection defaults",
      "new connection",

      "file browser",
      "sftp",
      "files",
      "agent",
      "ssh",
      "remote",
      "defaults",
      "new connection",
      "advanced",
      "external",
    ],
  },
  {
    id: "theme",
    label: "Theme",
    description: "Colors of the app and the terminal",
    category: "appearance",
    keywords: [
      "dark",
      "light",
      "color",
      "mode",
      "custom",
      "theme editor",
      "palette",
      // Common words for the same choice (#7139).
      "dark mode",
      "light mode",
      "color scheme",
      "system",
      "appearance",
      // A custom theme sets the terminal's colors, ANSI ones included.
      "terminal colors",
      "colours",
      "ansi",
      // The built-in high contrast pair is picked here (#7232).
      "high contrast",
      "contrast",
      "accessibility",
      "a11y",
    ],
  },
  {
    // The theme actions, not a setting: the "changed" filter never lists it (#9434).
    id: "customThemes",
    label: "Custom themes",
    description: "Make, edit, delete, import or export your own color themes",
    category: "appearance",
    keywords: [
      "theme",
      "themes",
      "custom",
      "custom theme",
      "new theme",
      "theme editor",
      "edit theme",
      "delete theme",
      "import",
      "export",
      "colors",
      "colours",
      "palette",
    ],
  },
  {
    id: "fontFamily",
    label: "Font family",
    description: "Terminal and editor font family",
    category: "appearance",
    keywords: ["font", "typeface", "monospace", "nerd font"],
  },
  {
    id: "fontSize",
    label: "Font size",
    description: "Terminal and editor font size in pixels",
    category: "appearance",
    keywords: ["font", "size", "text", "pixels"],
  },
  {
    id: "lineHeight",
    label: "Line height",
    description: "Terminal and editor line height; use 1.0 for seamless box-drawing characters",
    category: "appearance",
    keywords: ["line height", "line spacing", "spacing", "leading", "font", "box-drawing"],
  },
  {
    id: "defaultHorizontalScrolling",
    label: "Default horizontal scrolling",
    description: "Enable horizontal scrolling for new terminals by default",
    category: "terminal",
    keywords: ["scroll", "horizontal", "wrap", "overflow"],
  },
  {
    id: "scrollbackBuffer",
    label: "Scrollback buffer",
    description: "Number of lines to keep in the terminal scrollback buffer",
    category: "terminal",
    keywords: ["buffer", "history", "lines", "scroll"],
  },
  {
    id: "sessionLogRetentionDays",
    label: "Delete transcripts after",
    description: "Days a session transcript is kept in the default folder",
    category: "terminal",
    keywords: ["log", "logging", "transcript", "retention", "days", "delete", "clean up"],
  },
  {
    id: "sessionLogMaxSizeMb",
    label: "Folder size limit",
    description: "Size above which the oldest session transcripts are deleted",
    category: "terminal",
    keywords: ["log", "logging", "transcript", "retention", "size", "disk", "delete"],
  },
  {
    id: "cursorStyle",
    label: "Cursor style",
    description: "Terminal cursor shape",
    category: "terminal",
    keywords: ["cursor", "block", "underline", "bar", "caret"],
  },
  {
    id: "cursorBlink",
    label: "Cursor blink",
    description: "Whether the terminal cursor blinks",
    category: "terminal",
    keywords: ["cursor", "blink", "animation", "flash"],
  },
  {
    id: "defaultLineEnding",
    label: "Line ending",
    description: "Line ending sent on Enter and used to normalize pasted text",
    category: "terminal",
    keywords: [
      "line ending",
      "newline",
      "crlf",
      "lf",
      "cr",
      "enter",
      "return",
      "paste",
      "carriage return",
      "windows",
      "putty",
    ],
  },
  {
    id: "rightClickBehavior",
    label: "Right-click behavior",
    description: "Terminal right-click action: context menu or quick copy/paste",
    category: "terminal",
    keywords: ["right-click", "context menu", "copy", "paste", "quick action", "mouse"],
  },
  {
    id: "copyOnSelect",
    label: "Copy text when it is selected",
    description: "Copy terminal text to the clipboard as soon as it is selected",
    category: "terminal",
    keywords: ["copy on select", "select", "selection", "copy", "clipboard", "putty", "mouse"],
  },
  {
    id: "middleClickPaste",
    label: "Paste with middle-click",
    description: "Middle-click in the terminal pastes (the primary selection on Linux)",
    category: "terminal",
    keywords: ["middle-click", "middle click", "paste", "primary selection", "x11", "mouse"],
  },
  {
    id: "terminalCommandDecorations",
    label: "Show command marks",
    description:
      "Show a success/failure mark next to each finished command (needs shell integration)",
    category: "terminal",
    keywords: [
      "osc 133",
      "command",
      "prompt",
      "exit code",
      "status",
      "success",
      "failure",
      "gutter",
      "decoration",
      "shell integration",
      "command marks",
      // The label before #5633.
      "command status marks",
    ],
  },
  {
    id: "defaultShellIntegration",
    label: "Add shell hook to new sessions automatically",
    description:
      "Turn the shell hook (for command marks) on for new local, SSH and WSL connections",
    category: "terminal",
    keywords: [
      "ssh",
      "local",
      "wsl",
      "defaults",
      "command marks",
      // Earlier labels (before #5561 and #5633), so a search for them still lands here.
      "command marks (shell hook) by default",
      "command marks by default",
      "shell hook",
      "shell integration",
      "osc 133",
      "osc133",
      "new connection",
    ],
  },
  {
    id: "terminalInlineImages",
    label: "Inline images",
    description: "Render SIXEL and iTerm2 inline images in the terminal",
    category: "terminal",
    keywords: [
      "image",
      "images",
      "sixel",
      "iterm2",
      "imgcat",
      "img2sixel",
      "graphics",
      "picture",
      "inline",
      "osc 1337",
    ],
  },
  {
    id: "combineEmoji",
    label: "Combine emoji (experimental)",
    description: "Show emoji sequences (families, skin tones, flags) as one double-width glyph",
    category: "terminal",
    keywords: [
      "emoji",
      "grapheme",
      "zwj",
      "skin tone",
      "flag",
      "unicode",
      "width",
      "cluster",
      "experimental",
    ],
  },
  {
    id: "backgroundTabOutputMark",
    label: "Mark background tabs with new output",
    description: "A tab that is not shown gets a dot when its terminal prints output",
    category: "terminal",
    keywords: [
      "activity",
      "output",
      "new output",
      "background",
      "tab",
      "mark",
      "dot",
      "unseen",
      "bell",
      "notify",
    ],
  },
  {
    id: "terminalBell",
    label: "Bell",
    description: "What a terminal bell does: flash the terminal and mark the window, or nothing",
    category: "terminal",
    keywords: [
      "bell",
      "beep",
      "bel",
      "visual bell",
      "flash",
      "attention",
      "dock",
      "taskbar",
      "notify",
      "alert",
      "sound",
    ],
  },
  {
    id: "screenReaderMode",
    label: "Screen reader mode",
    description: "Expose terminal output to assistive technology (screen readers)",
    category: "accessibility",
    keywords: [
      "screen reader",
      "accessibility",
      "a11y",
      "assistive",
      "aria",
      "voiceover",
      "nvda",
      "jaws",
      "narrator",
    ],
  },
  {
    id: "reduceMotion",
    label: "Reduce motion",
    description: "Stop animations and transitions: follow the system, or turn it on or off",
    category: "accessibility",
    keywords: [
      "reduce motion",
      "reduced motion",
      "animation",
      "animations",
      "transition",
      "motion sickness",
      "vestibular",
      "accessibility",
      "a11y",
    ],
  },
  {
    id: "a11yCursorBlink",
    label: "Cursor blink",
    description: "Whether the terminal cursor blinks (the same setting as under Terminal)",
    category: "accessibility",
    keywords: ["cursor", "blink", "blinking", "flash", "motion", "accessibility"],
  },
  {
    id: "a11yCursorStyle",
    label: "Cursor style",
    description: "Block, underline or bar terminal cursor (set under Terminal)",
    category: "accessibility",
    keywords: [
      "cursor",
      "cursor style",
      "block",
      "underline",
      "bar",
      "visibility",
      "accessibility",
    ],
  },
  {
    id: "interfaceZoom",
    label: "Interface size",
    description: "Zoom level of the whole window, also changed by the zoom shortcuts",
    category: "accessibility",
    keywords: [
      "zoom",
      "interface size",
      "scale",
      "ui size",
      "bigger",
      "larger",
      "smaller",
      "magnify",
      "percent",
      "accessibility",
      // What other apps call it (#7139).
      "density",
      "compact",
    ],
  },
  {
    id: "a11yTextSize",
    label: "Text size",
    description: "Terminal and editor font size (set under Appearance)",
    category: "accessibility",
    keywords: ["text size", "font size", "font", "larger text", "readability", "accessibility"],
  },
  {
    id: "strongerTerminalContrast",
    label: "Stronger terminal contrast",
    description:
      "Raise the minimum contrast of terminal text from 3:1 to 7:1 (always on with high-contrast themes)",
    category: "accessibility",
    keywords: [
      "contrast",
      "high contrast",
      "readability",
      "low vision",
      "wcag",
      "terminal",
      "accessibility",
    ],
  },
  {
    id: "a11yTheme",
    label: "Theme and colors",
    description:
      "Pick a contrast-checked color theme, such as High contrast dark or light (set under Appearance)",
    category: "accessibility",
    keywords: ["theme", "contrast", "colors", "dark", "light", "high contrast", "accessibility"],
  },
  {
    id: "syntaxHighlighting",
    label: "Syntax highlighting",
    description: "Colorize errors, URLs, paths, IPs, and other patterns in plain terminal output",
    category: "terminal",
    keywords: [
      "syntax",
      "highlight",
      "highlighting",
      "colorize",
      "color",
      "error",
      "warning",
      "url",
      "path",
      "ip",
      "regex",
      "rule",
      "output",
      "terminal",
    ],
  },
  {
    id: "shellIntegrationRegistration",
    label: "Add to your file manager",
    description: "Add or remove “Open in termiHub” in the file manager's right-click menu",
    category: "shell-integration",
    keywords: [
      "file manager integration",
      "file manager",
      "shell integration",
      "context menu",
      "right-click",
      "explorer",
      "finder",
      "nautilus",
      "register",
      "install",
      "reinstall",
      "uninstall",
      "add",
      "remove",
      // Not "update": "update" is about app and plugin updates (#8451).
      "open in termihub",
    ],
  },
  {
    id: "shellIntegrationEntries",
    label: "Quick-access entries",
    description: "Configure the entries shown in your file manager's right-click menu",
    category: "shell-integration",
    keywords: ["entry", "quick access", "context menu", "shell", "connection", "picker", "reorder"],
  },
  {
    id: "shellIntegrationFallback",
    label: "When opening a folder",
    description: "Ask which session or open a new terminal when no quick-access entry matches",
    category: "shell-integration",
    keywords: [
      "fallback",
      "picker",
      "default shell",
      "shell integration",
      "file manager integration",
      "new window",
      "no entry matches",
    ],
  },
  {
    id: "shellIntegrationNewWindow",
    label: "Always open a new window",
    description: "Open sessions from the file manager in a new window instead of a tab",
    category: "shell-integration",
    keywords: ["new window", "window", "tab", "shell integration", "file manager integration"],
  },
  {
    id: "shellIntegrationLinux",
    label: "Linux file managers",
    description: "Install Nautilus, KDE, or Thunar file-manager integrations on Linux",
    category: "shell-integration",
    keywords: ["linux", "nautilus", "kde", "dolphin", "thunar", "file manager", "service menu"],
  },
  {
    id: "keybindings",
    label: "Keyboard shortcuts",
    description: "Customize keyboard shortcuts and key bindings",
    category: "keyboard",
    keywords: [
      "keyboard",
      "shortcut",
      "keybinding",
      "hotkey",
      "key combination",
      "binding",
      // The ⌘ → Ctrl remote-desktop mapping lives on this panel (#6930).
      "command key",
      "cmd",
      "windows key",
      "remote desktop",
      // What people do on this page (#7139).
      "rebind",
      "remap",
      "conflict",
      "reset shortcuts",
      // The page's "Save HTML cheat sheet" (#9143).
      "cheat sheet",
      "print",
      "pdf",
    ],
  },
  {
    id: "terminalKeyPassthrough",
    label: "Pass through shell keys when terminal is focused",
    description: "Send shell, tmux, vim and SSH keys to the terminal instead of app shortcuts",
    category: "keyboard",
    keywords: ["keyboard", "shortcut", "passthrough", "shell keys", "tmux", "vim", "ctrl"],
  },
  {
    id: "editorShortcutDelegation",
    label: "Let editor tabs handle their own editing shortcuts",
    description: "Find, Replace and Select All go to the focused editor tab",
    category: "keyboard",
    keywords: ["keyboard", "shortcut", "editor", "find", "replace", "select all"],
  },
  {
    id: "remoteDesktopCommandKey",
    label: "⌘ Command key in remote desktops sends",
    description: "Whether ⌘ sends Ctrl or the Windows key to a remote desktop (macOS)",
    category: "keyboard",
    keywords: ["keyboard", "command key", "cmd", "windows key", "remote desktop", "ctrl"],
  },
  {
    id: "credentialStorageMode",
    label: "Saved passwords",
    description: "How connection passwords and keys are stored",
    category: "security",
    keywords: [
      "credential",
      "keychain",
      // The system store's names on Windows and Linux (#7183).
      "credential manager",
      "keyring",
      "secret service",
      "gnome keyring",
      "kwallet",
      "master password",
      "security",
      "encryption",
      "password",
      // The store's old names (#8647): typing them still finds the section.
      "credential storage",
      "credential store",
      "vault",
    ],
  },
  {
    id: "credentialAutoLockMinutes",
    label: "Auto-lock timeout",
    description: "Lock saved passwords after inactivity",
    category: "security",
    keywords: [
      "auto-lock",
      "timeout",
      "lock",
      "inactivity",
      "minutes",
      "touch id",
      "windows hello",
      "biometric",
      "fingerprint",
      "unlock",
      "lock now",
    ],
  },
  {
    id: "savedConnectionSecrets",
    label: "Saved connection passwords",
    description: "Which connections have a saved password or passphrase, and forget one",
    category: "security",
    keywords: [
      "saved",
      "password",
      "passphrase",
      "forget",
      "clear",
      "remove",
      "credential",
      "keychain",
      "rotate",
    ],
  },
  {
    id: "sharedCredentials",
    label: "Shared credentials",
    description:
      "Passwords and key passphrases shared by several connections, changed in one place",
    category: "security",
    keywords: [
      "shared",
      "credential",
      "named",
      "password",
      "passphrase",
      "rotate",
      "bastion",
      "reuse",
    ],
  },
  {
    id: "credentialVaultBackup",
    label: "Back up saved passwords",
    description: "Saved passwords are backed up with your other data in Backup & restore",
    category: "security",
    keywords: [
      // Its name and actions until #5860 (one backup flow).
      "credential vault backup",
      "export vault",
      "import vault",
      "credential",
      "vault",
      "export",
      "import",
      "backup",
      "restore",
      "migrate",
      "passphrase",
      "password",
      "encrypted",
    ],
  },
  {
    id: "rdpTrustedCertificates",
    label: "Remembered RDP certificates",
    description: "Review and revoke RDP server certificates you chose to trust",
    category: "trusted-hosts",
    experimental: true,
    keywords: [
      // Under Security until #6677.
      "security",
      "trusted hosts",
      "rdp",
      "certificate",
      "cert",
      "trust",
      "fingerprint",
      "remote desktop",
      "revoke",
      "forget",
      "known hosts",
      "mitm",
    ],
  },
  {
    id: "sshTrustedHostKeys",
    label: "Remembered SSH host keys",
    description: "Review and revoke SSH host keys you chose to trust",
    category: "trusted-hosts",
    keywords: [
      // Under Security until #6677.
      "security",
      "trusted hosts",
      "ssh",
      "host key",
      "hostkey",
      "trust",
      "fingerprint",
      "sha256",
      "revoke",
      "forget",
      "known hosts",
      "known_hosts",
      "mitm",
    ],
  },
  {
    id: "workflowLocalProcess",
    label: "Local programs run by automations",
    description:
      "Allow automations to run local programs on this computer, and manage which programs and commands are allowed",
    category: "local-programs",
    keywords: [
      "local programs",
      "automation",
      "workflow",
      "workflow local process execution",
      "allow workflows to run local programs",
      "local process",
      "run-local-process",
      "confirmed commands",
      "imported automation",
      "revoke",
      "execute",
      "program",
      "allowlist",
      "authorize",
      // Under Security until #6677.
      "security",
      "spawn",
    ],
  },
  {
    id: "workspaceImportConfirmations",
    label: "Imported workspace confirmations",
    description:
      "See and revoke the imported workspace commands and connections confirmed on this machine",
    category: "trusted-hosts",
    keywords: [
      "workspace",
      "imported",
      "import",
      "allowlist",
      "confirm",
      "confirmation",
      "revoke",
      "trust",
      "command",
      "connection",
      // Under Security until #6677.
      "security",
    ],
  },
  {
    id: "fileLanguageMappings",
    label: "File type mappings",
    description: "Map filenames and extensions to syntax highlighting languages",
    category: "editor",
    keywords: ["syntax", "highlight", "language", "filetype", "extension", "mapping", "monaco"],
  },
  {
    id: "installedLanguagePackages",
    label: "Language packages",
    description:
      "Install additional syntax highlighting packages from Shiki's TextMate grammar library",
    category: "editor",
    keywords: [
      "language",
      "package",
      "syntax",
      "highlight",
      "grammar",
      "textmate",
      "shiki",
      "install",
      "astro",
      "svelte",
      "zig",
      "dart",
      "elixir",
    ],
  },
  {
    id: "customLanguageGrammars",
    label: "Custom language grammars",
    description: "Import custom TextMate grammar files (.tmLanguage.json) for your own languages",
    category: "editor",
    keywords: [
      "custom",
      "language",
      "grammar",
      "textmate",
      "tmLanguage",
      "import",
      "syntax",
      "highlight",
    ],
  },
  {
    id: "serialPortScanPrefixes",
    label: "Serial port scan prefixes",
    description:
      "Linux /dev prefixes scanned to discover serial ports that the system library may not enumerate (e.g. ttyAMA* on Raspberry Pi)",
    category: "serial",
    keywords: [
      "serial",
      "port",
      "tty",
      "uart",
      "linux",
      "raspberry pi",
      "embedded",
      "device",
      "prefix",
      "scan",
      "ttyAMA",
      "ttyS",
      "ttyUSB",
    ],
  },
  {
    id: "closeLiveSessionConfirm",
    label: "Ask before closing a live session",
    description:
      "Whether closing a tab, panel or group with a running session asks first: only when a program is running, always, only for keyboard shortcuts, only for mouse closes, or never",
    category: "safety-prompts",
    keywords: [
      "confirm",
      "close",
      "tab",
      "panel",
      "split",
      "group",
      "live",
      "session",
      "shortcut",
      "keyboard",
      "ctrl+w",
      "cmd+w",
      "mouse",
      "middle-click",
      "ssh",
      "serial",
      "shell",
      "kill",
      "prompt",
      "dialog",
    ],
  },
  {
    id: "shellExitTabAction",
    label: "When a shell exits normally",
    description:
      "Close a local, WSL or Docker shell's tab when you end the shell with exit or Ctrl+D, or keep it open",
    category: "safety-prompts",
    keywords: [
      "exit",
      "logout",
      "ctrl+d",
      "close",
      "tab",
      "shell",
      "ended",
      "process exited",
      "keep",
      "close on exit",
      "closeOnExit",
    ],
  },
  {
    id: "confirmCloseBackgroundTab",
    label: "Ask before closing a background session tab",
    description:
      "Ask before closing a tab whose background session keeps running. Either way the tab closes with a notice that offers Reattach",
    category: "safety-prompts",
    keywords: [
      "confirm",
      "notice",
      "close",
      "tab",
      "background",
      "session",
      // The glossary's old name for a background session (#6312).
      "persistent session",
      "persistent",
      "attached",
      "detach",
      "running",
      "prompt",
      "dialog",
    ],
  },
  {
    id: "warnMultiLinePaste",
    label: "Ask before a multi-line paste",
    description:
      "Ask before pasting several lines into a terminal that runs each line as a command as it arrives (bracketed paste off)",
    category: "safety-prompts",
    keywords: [
      "paste",
      "multi-line",
      "multiline",
      "newline",
      "line break",
      "clipboard",
      "bracketed paste",
      "confirm",
      "serial",
      "telnet",
      "prompt",
      "dialog",
    ],
  },
  {
    id: "confirmUndoableDelete",
    label: "Ask before deletes that can be undone",
    description:
      "Ask before deleting a connection or folder, a remote agent, an automation, a workspace, a schedule, a monitor, a Wake-on-LAN device, a tunnel or file server, or a custom theme. Each of those confirms offers Don't ask again, which turns this off. Deleting several items, or one that others use or that is connected or running, always asks. The Undo toast appears either way",
    category: "safety-prompts",
    keywords: [
      // The label before #10212.
      "confirm before deletes that can be undone",
      "confirm",
      "delete",
      "remove",
      "undo",
      "don't ask again",
      "connection",
      "folder",
      "agent",
      "remote agent",
      "automation",
      "workspace",
      "schedule",
      "monitor",
      "wake-on-lan",
      "wol",
      "service",
      "file server",
      "theme",
      "tunnel",
      // The glossary's old name for a tunnel (#6159).
      "port forwarding",
      "prompt",
      "dialog",
    ],
  },
  {
    id: "warnLargePortScan",
    label: "Warn before a large port check",
    description:
      "Show a warning before starting a port check that probes a very large number of host/port combinations",
    category: "safety-prompts",
    keywords: [
      // Its name before the port tool became "Port check" (#7089).
      "Warn before a large port scan",
      "check",
      "warn",
      "port",
      "scan",
      "scanner",
      "large",
      "network",
      "confirm",
      "prompt",
      "dialog",
      "probe",
    ],
  },
  {
    id: "warnLargePingSweep",
    label: "Warn before a large ping sweep",
    description:
      "Show a warning before starting a Ping Sweep across a very large number of hosts (e.g. a wide CIDR block)",
    category: "safety-prompts",
    keywords: [
      "warn",
      "ping",
      "sweep",
      "subnet",
      "range",
      "cidr",
      "large",
      "network",
      "confirm",
      "prompt",
      "dialog",
      "host",
    ],
  },
  {
    id: "fileLogLevel",
    label: "Log file verbosity",
    description: "How much detail termiHub writes to its log file; raise it when reporting a bug",
    category: "general",
    keywords: [
      "log",
      "logs",
      "logging",
      "log level",
      "verbosity",
      "debug",
      "trace",
      "diagnostics",
      "troubleshoot",
      "troubleshooting",
      "bug report",
      "termihub.log",
      "file log",
      "support",
      "report a problem",
      "log viewer",
    ],
  },
  {
    id: "showCrashReportNotice",
    label: "Crash report notice",
    description:
      "Offer to view or export the local crash report on the next start after a crash; list past crash reports; export a diagnostics bundle",
    category: "general",
    keywords: [
      "crash",
      "crash report",
      "crash reports",
      "diagnostics",
      "export diagnostics",
      "bug report",
      "notice",
      "privacy",
      "telemetry",
      "troubleshoot",
    ],
  },
  {
    id: "experimentalFeaturesEnabled",
    label: EXPERIMENTAL_SETTING_LABEL,
    description: EXPERIMENTAL_SETTING_HINT,
    category: "general",
    keywords: [
      "experimental",
      "beta",
      "preview",
      "unstable",
      "hidden",
      "features",
      "labs",
      "workflows",
      "automations",
      "run local process",
      "remote agents",
      "rdp",
      "vnc",
    ],
  },
  {
    id: "frontendPluginsEnabled",
    label: "Enable frontend (JavaScript) plugins",
    description:
      "Experimental: run plugin-provided JavaScript (protocol parsers, status-bar widgets) in the app. Off by default — these plugins run with full access and weak isolation.",
    category: "plugins",
    keywords: [
      // In the folded Advanced group until #5860.
      "advanced",

      "plugin",
      "frontend",
      "javascript",
      "experimental",
      "security",
      "parser",
      "widget",
      "untrusted",
      "sandbox",
    ],
  },
  {
    id: "pluginBrowse",
    label: "Browse plugins",
    description:
      "Add a plugin: list the curated plugin index and install from it. Fetched only when you click Browse; installs are checksum-verified and always need your confirmation.",
    category: "plugins",
    keywords: [
      "plugin",
      "add",
      "add a plugin",
      "browse",
      "discover",
      "catalog",
      "store",
      "marketplace",
      "index",
      "install",
      "download",
    ],
  },
  {
    id: "pluginInstallFromFile",
    label: "Install a plugin from a file",
    description:
      "Add a plugin: pick a .termihub-plugin package on this computer and review it before it is installed.",
    category: "plugins",
    keywords: [
      "plugin",
      "add",
      "add a plugin",
      "install",
      "install from file",
      "from file",
      "file",
      "package",
      "termihub-plugin",
      "local",
    ],
  },
  {
    id: "pluginInstallFromUrl",
    label: "Install a plugin from a URL",
    description:
      "Add a plugin: download an https:// package, checked against the SHA-256 its author publishes, and review it before it is installed.",
    category: "plugins",
    keywords: [
      "plugin",
      "add",
      "add a plugin",
      "install",
      "install from url",
      "from url",
      "url",
      "link",
      "download",
      "sha-256",
      "sha256",
      "checksum",
    ],
  },
  {
    id: "pluginIndexUrl",
    label: "Plugin index URL",
    description:
      "Use a different plugin index: the index Browse lists (termiHub-maintained by default). Only use indexes you trust.",
    category: "plugins",
    keywords: [
      "plugin",
      "index",
      "plugin index",
      "different index",
      "custom index",
      "catalog",
      "url",
      "source",
      "mirror",
    ],
  },
  {
    id: "pluginUpdateCheckEnabled",
    label: "Check for plugin updates automatically",
    description:
      "Off by default. When on, plugins that publish an update URL are checked once a day. Updates are never installed without your confirmation.",
    category: "plugins",
    keywords: ["plugin", "update", "upgrade", "version", "check", "automatic", "periodic"],
  },
  {
    id: "nativePluginsEnabled",
    label: "Enable native plugins",
    description:
      "Off by default: native plugins run in a separate, sandboxed process. Each must be trusted individually before it loads.",
    category: "plugins",
    keywords: [
      "plugin",
      "native",
      "sandbox",
      "backend",
      "security",
      "trust",
      "acknowledge",
      "untrusted",
      "sandbox",
      "privileges",
    ],
  },
  {
    id: "restoreLastSessionOnStartup",
    label: t("restore.setting.label"),
    description: t("restore.setting.description"),
    category: "sessions",
    keywords: [
      // The setting's old name (#7078), so searching for it still finds it.
      "restore last session on startup",
      "restore previous session",
      "restore session",
      "restore",
      "session",
      "startup",
      "reopen",
      "tabs",
      "layout",
      "persist",
      "remember",
      "last",
      "previous",
      "ask",
      "always",
      "never",
      "mode",
    ],
  },
  {
    id: "sessionHistoryEnabled",
    label: "Auto-save sessions to history",
    description: "Record every session opened so it can be reconnected from Recent Sessions",
    category: "sessions",
    keywords: ["session", "history", "recent", "record", "auto-save", "mobaxterm", "quick connect"],
  },
  {
    id: "sessionHistoryLimit",
    label: "Session history limit",
    description: "Maximum number of recent sessions to keep before the oldest is evicted",
    category: "sessions",
    keywords: ["session", "history", "limit", "recent", "max", "count", "evict"],
  },
  {
    id: "showRecentSessions",
    label: "Show recent sessions panel",
    description: "Show the Recent Sessions sidebar panel and its activity-bar icon",
    category: "sessions",
    keywords: ["session", "history", "recent", "sidebar", "panel", "show", "hide"],
  },
  {
    id: "networkToolHistoryEnabled",
    label: "Record network tool history",
    description:
      "Keep a local history of finished network tool runs (ping, traceroute, port scan, DNS, …) and HTTP monitor checks to revisit, re-run and export",
    category: "sessions",
    keywords: [
      "network",
      "tools",
      "history",
      "ping",
      "traceroute",
      "port scan",
      "dns",
      "http monitor",
      "checks",
      "results",
      "record",
      "clear",
      "privacy",
    ],
  },
  {
    id: "provideXServerAutomatically",
    label: "Provide X server automatically",
    description: "Start a local X server automatically for X11 forwarding",
    category: "x-server",
    keywords: ["advanced", "x server", "x11", "xserver", "display", "vcxsrv", "forwarding", "gui"],
  },
  {
    id: "stopXServerWhenIdle",
    label: "Stop X server when idle",
    description: "Shut down the auto-provided X server when no connection uses it",
    category: "x-server",
    keywords: ["advanced", "x server", "x11", "idle", "stop", "shutdown", "display"],
  },
  {
    id: "pluginSettings",
    label: "Plugin settings",
    description: "Configure settings for installed plugins that declare them",
    category: "plugins",
    keywords: [
      // In the folded Advanced group until #5860.
      "advanced",

      "plugin",
      "plugins",
      "extension",
      "addon",
      "add-on",
      "settings",
      "configure",
      "manifest",
      "schema",
    ],
  },
  {
    id: "backupRestore",
    label: "Backup & restore",
    description:
      "Save your connections, settings and saved passwords to one passphrase-locked file, and restore it on any computer",
    category: "backup",
    keywords: [
      "backup",
      "back up everything",
      "restore",
      "export",
      "import",
      "migrate",
      "new machine",
      "transfer",
      "vault",
      "plugins",
      // Not "host keys" / "known hosts": a backup carries them, but a search for
      // them is about managing them, on Trusted hosts and Stored data (#8404).
      // Not "passwords": that search is about the passwords themselves; the
      // older export and Stored data rows carry it (#8451).
    ],
  },
  {
    // The older-export row on Backup & restore, on its own so a search for the
    // old vault export shows that row, not the whole backup block (#8451).
    id: "backupOlderPasswordExport",
    label: "Older password export",
    description: t("savedPasswords.olderExport.searchDescription"),
    category: "backup",
    keywords: [
      "older export",
      "credential vault backup",
      "export vault",
      "import vault",
      "vault",
      "passwords",
    ],
  },
  {
    // The Stored data block as a whole; each row has an entry of its own below,
    // so a search shows only the rows it names, not the whole list (#8451).
    id: "storedData",
    label: "Stored data",
    description: "What termiHub keeps on this computer, and one way to remove each kind",
    category: "backup",
    keywords: ["stored data", "erase", "wipe", "privacy", "traces", "hand over", "what is kept"],
  },
  {
    // Each Stored data row is labelled by its action (#8451), so "clear",
    // "forget" or "delete" ranks the rows that do it above a passing keyword.
    id: "storedDataLocation",
    label: "Where termiHub keeps your data",
    description: "The folder with your settings, connections and the other data files",
    category: "backup",
    keywords: [
      "data location",
      "data folder",
      "config folder",
      "settings file",
      "settings.json",
      "connections.json",
      "where is my data",
      "file location",
      "show in finder",
      "show in explorer",
      "copy path",
    ],
  },
  {
    id: "storedDataSessionHistory",
    label: "Clear session history",
    description: "Remove the recorded sessions Recent Sessions lists",
    category: "backup",
    keywords: ["session history", "history", "recent sessions", "privacy", "traces"],
  },
  {
    id: "storedDataNetworkHistory",
    label: "Clear network tool history",
    description: "Remove the recorded network tool runs and HTTP monitor checks",
    category: "backup",
    keywords: ["network tool history", "history", "ping", "traceroute", "privacy", "traces"],
  },
  {
    id: "storedDataSshHostKeys",
    label: "Forget all host keys",
    description: "Remove every remembered SSH host key; each host asks to be trusted again",
    category: "backup",
    keywords: ["remembered ssh host keys", "host keys", "known hosts", "ssh", "clear"],
  },
  {
    id: "storedDataRdpCertificates",
    label: "Forget all certificates",
    description: "Remove every remembered RDP certificate",
    category: "backup",
    keywords: ["remembered rdp certificates", "certificates", "rdp", "clear"],
    // The row shows only with the graphical connection types (#5365).
    experimental: true,
  },
  {
    id: "storedDataImportedConfirmations",
    label: "Revoke all confirmations",
    description: "Imported workspace commands and connections wait for confirmation again",
    category: "backup",
    keywords: ["imported workspace confirmations", "confirmations", "imported", "clear"],
  },
  {
    id: "storedDataSavedPasswords",
    label: "Delete all saved passwords",
    description: "Remove every saved connection password and key passphrase",
    category: "backup",
    keywords: ["saved passwords", "passwords", "credentials", "passphrases", "clear"],
  },
  {
    id: "storedDataSkippedUpdate",
    label: "Clear skipped update",
    description: "Offer the skipped version again on the next update check",
    category: "backup",
    keywords: ["skipped update", "skip", "version"],
  },
  {
    id: "resetAllSettings",
    label: "Reset all settings to defaults",
    description:
      "Put every preference back to how termiHub ships; connections, saved passwords and automations stay",
    category: "backup",
    keywords: [
      "reset",
      "reset all",
      "reset settings",
      "defaults",
      "factory",
      "restore defaults",
      "start over",
      "broken configuration",
      "privacy",
    ],
  },
  {
    id: "importMobaxterm",
    label: "Import from MobaXterm",
    description:
      "Bring saved MobaXterm sessions and their folders into termiHub (one-time migration)",
    category: "import",
    keywords: [
      "from another tool",
      "mobaxterm",
      "moba",
      "import",
      "migrate",
      "migration",
      "switch",
      "sessions",
      "bookmarks",
      "mxtsessions",
      "ini",
    ],
  },
  {
    id: "importPutty",
    label: "Import from PuTTY",
    description:
      "Bring saved PuTTY sessions and host keys into termiHub, from this computer or a .reg export",
    category: "import",
    keywords: [
      "from another tool",
      "putty",
      "import",
      "migrate",
      "migration",
      "switch",
      "sessions",
      "saved sessions",
      "registry",
      "reg",
      "host keys",
    ],
  },
  {
    id: "importSshConfig",
    label: "Import from ~/.ssh/config",
    description: "Create saved SSH connections from the hosts in your OpenSSH client config",
    category: "import",
    keywords: [
      // In the folded Advanced group until #5860.
      "advanced",
      "from another tool",
      "ssh",
      "ssh config",
      "openssh",
      "hosts",
      "import",
      "bulk",
      "onboard",
    ],
  },
  {
    id: "importInventory",
    label: "Onboard hosts from a CSV / inventory",
    description: "Create many saved connections at once from a CSV or inventory file",
    category: "import",
    keywords: [
      "from another tool",
      "csv",
      "inventory",
      "fleet",
      "onboard",
      "hosts",
      "bulk",
      "import",
      "tsv",
    ],
  },
  {
    id: "importExportConnections",
    label: "Import / export connections",
    description: "Move saved connections and folders between termiHub installs as a JSON file",
    category: "import",
    keywords: [
      "between termihub installs",
      "import",
      "export",
      "json",
      "connections",
      "share",
      "transfer",
      "file",
    ],
  },
  {
    id: "importExportAutomations",
    label: "Import / export automations",
    description: "Move automations between termiHub installs as a JSON file",
    category: "import",
    keywords: [
      "between termihub installs",
      "import",
      "export",
      "json",
      "automations",
      "macros",
      "workflows",
      "share",
      "file",
    ],
  },
  {
    id: "importExportWorkspaces",
    label: "Import / export workspaces",
    description: "Move saved workspaces between termiHub installs as a JSON file",
    category: "import",
    keywords: [
      "between termihub installs",
      "import",
      "export",
      "json",
      "workspaces",
      "layouts",
      "share",
      "file",
    ],
  },
  {
    id: "importExportSettings",
    label: "Import / export settings",
    description:
      "Move your preferences only (appearance, terminal, keyboard and the rest) without connections or passwords",
    category: "import",
    keywords: [
      "between termihub installs",
      "import",
      "export",
      "settings",
      "preferences",
      "settings only",
      "backup",
      "restore",
      "move",
      "new machine",
    ],
  },
  {
    id: "importExportShortcuts",
    label: "Import / export keyboard shortcuts",
    description: "Move your custom keyboard shortcuts between termiHub installs as a JSON file",
    category: "import",
    keywords: [
      "between termihub installs",
      "import",
      "export",
      "json",
      "keyboard",
      "shortcuts",
      "keybindings",
      "hotkeys",
      "file",
    ],
  },
  {
    id: "importExportThemes",
    label: "Import / export themes",
    description: "Move custom themes between termiHub installs as a JSON file",
    category: "import",
    keywords: [
      "between termihub installs",
      "import",
      "export",
      "json",
      "theme",
      "themes",
      "colors",
      "appearance",
      "file",
    ],
  },
  {
    id: "portableMode",
    label: "Portable mode",
    description: "Run termiHub from a USB drive or any directory without system installation",
    category: "portable",
    keywords: [
      "advanced",

      "portable",
      "usb",
      "travel",
      "self-contained",
      "data directory",
      "marker",
      "no install",
    ],
  },
  {
    id: "portableMigration",
    label: "Config migration",
    description: "Export or import configuration between installed and portable mode",
    category: "portable",
    keywords: ["advanced", "export", "import", "migrate", "copy", "transfer", "backup", "portable"],
  },
  {
    id: "schedules",
    label: "Schedules",
    description:
      "Scheduled automation runs: listed, edited, paused and deleted in the Automations sidebar",
    category: "schedules",
    keywords: [
      // In the folded Advanced group until #5860.
      "advanced",
      "automation",
      "automations",

      "schedule",
      "scheduled",
      "cron",
      "timer",
      "pause",
      "resume",
      "macro",
      "workflow",
      "automation",
    ],
  },
  {
    id: "externalConnectionFiles",
    label: "External connection files",
    description:
      "Load shared connection configs from external JSON files, e.g. from a git repository",
    category: "external-files",
    keywords: [
      "external",
      "connection file",
      "json",
      "shared connections",
      "git",
      "team",
      "import",
      "reload",
    ],
  },
  {
    id: "powerMonitoring",
    label: "Host monitoring",
    description: "Show CPU, memory, disk and network for SSH connections",
    category: "monitoring",
    // "advanced" / "external" keep the pre-#5775 home (External files ▸ Advanced) findable;
    // "agent" keeps the pre-#5930 hint ("via SSH agent connections") findable.
    keywords: [
      // Its name until #5860.
      "power monitoring",
      "power",
      "monitoring",
      "cpu",
      "memory",
      "agent",
      "ssh",
      "advanced",
      "external",
    ],
  },
  {
    id: "monitorLocalShells",
    label: "Monitor local shells",
    description: "Show CPU, memory, disk and network for this computer in local shell tabs",
    category: "monitoring",
    keywords: [
      "monitoring",
      "local",
      "shell",
      "cpu",
      "memory",
      "host metrics",
      "advanced",
      "external",
    ],
  },
  {
    id: "statusBarMetrics",
    label: "Status bar metrics",
    description: "The host metrics shown in the status bar: CPU, memory, disk, swap, network",
    category: "monitoring",
    keywords: [
      "status bar",
      "metrics",
      "chips",
      "swap",
      "cpu",
      "memory",
      "disk",
      "network",
      "monitoring",
      "advanced",
      "external",
    ],
  },
  {
    id: "monitoringWarnPercent",
    label: "Warn at",
    description: "Host usage at which the status bar and the host menu turn amber",
    category: "monitoring",
    keywords: ["threshold", "warning", "amber", "severity", "disk", "memory", "monitoring"],
  },
  {
    id: "monitoringCriticalPercent",
    label: "Critical at",
    description: "Host usage at which the status bar and the host menu turn red",
    category: "monitoring",
    keywords: ["threshold", "critical", "red", "severity", "disk", "memory", "monitoring"],
  },
  {
    id: "monitoringIntervalMs",
    label: "Refresh every",
    description: "How often new host monitors read CPU, memory, disk and network",
    category: "monitoring",
    keywords: ["refresh", "interval", "rate", "seconds", "polling", "monitoring"],
  },
  {
    id: "monitoringHostAlerts",
    label: "Alert when a host needs a look",
    description: "Notify when a host in a background tab is critical or its monitor goes offline",
    category: "monitoring",
    keywords: ["alert", "notification", "critical", "offline", "background", "monitoring"],
  },
  {
    id: "trustedPublishers",
    label: "Trusted publishers",
    description: "Publisher keys termiHub trusts to sign plugins",
    category: "plugins",
    keywords: [
      "trusted publisher",
      "publisher",
      "signing key",
      "signature",
      "verified",
      "plugin",
      "revoke",
    ],
  },
  {
    id: "updateAutoCheck",
    label: "Check for updates automatically",
    description: "Check for app updates on startup and every 24 hours while running",
    category: "updates",
    keywords: [
      "update",
      "updates",
      // The label before #5846.
      "auto-check for updates",
      "auto-check",
      "auto check",
      "automatic",
      "startup",
      "release",
    ],
  },
  {
    id: "updateStatus",
    label: "Update status",
    description: "Current and latest version, last check time, and Check for updates",
    category: "updates",
    keywords: ["update", "updates", "version", "check now", "build", "download", "latest"],
  },
  {
    // About is an overlay, not a page: its result on Updates opens it (#8404).
    id: "aboutTermihub",
    label: "About termiHub",
    description: "Version, build, license, third-party notices and project links",
    category: "updates",
    keywords: [
      "about",
      "license",
      "licenses",
      "third-party",
      "third party",
      "notices",
      "open source",
      "privacy",
      "github",
      "version",
      "build",
    ],
  },
];

/** Each category's name in the nav, by id. */
const CATEGORY_LABELS = new Map<string, string>(CATEGORIES.map((c) => [c.id, c.label]));

/** Options for {@link filterSettings} and {@link getMatchingCategories}. */
export interface SettingsFilterOptions {
  /**
   * Whether experimental features are enabled. When false (the default),
   * entries marked `experimental` are never returned (#5365).
   */
  experimental?: boolean;
  /**
   * The registry ids whose setting differs from its default
   * (`changedSettingIds`), for a query with a {@link CHANGED_FILTER_WORDS}
   * word (#7920). Missing means none is changed.
   */
  changedIds?: ReadonlySet<string>;
}

/**
 * Query words that list only the settings changed from their default (#7920):
 * "changed" shows every one, "changed cursor" the changed cursor settings.
 */
export const CHANGED_FILTER_WORDS: readonly string[] = ["changed", "modified"];

/** Whether the query asks for the settings changed from their default. */
export function isChangedFilterQuery(query: string): boolean {
  return searchWords(query).some((word) => CHANGED_FILTER_WORDS.includes(word));
}

/**
 * The words of a search query: lower-cased, split on whitespace, empty ones
 * dropped. `"  Dark   Theme "` → `["dark", "theme"]`.
 */
export function searchWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * Whether `haystack` contains every one of `words`, in any order (#7139). The
 * words are expected lower-case ({@link searchWords}); the haystack is
 * lower-cased here. No words matches everything.
 */
export function containsEveryWord(haystack: string, words: readonly string[]): boolean {
  const text = haystack.toLowerCase();
  return words.every((word) => text.includes(word));
}

/**
 * Filter settings by a search query. Every word of the query must appear
 * somewhere in the label, description, category (id and nav name) or keywords,
 * in any order (#7139: "dark theme" finds Theme, whose keywords say "dark").
 * Case-insensitive. Experimental-only entries are excluded unless
 * `options.experimental` is true. A {@link CHANGED_FILTER_WORDS} word keeps
 * only the entries in `options.changedIds` (#7920).
 */
export function filterSettings(
  query: string,
  { experimental = false, changedIds }: SettingsFilterOptions = {}
): SettingDefinition[] {
  const allWords = searchWords(query);
  const words = allWords.filter((word) => !CHANGED_FILTER_WORDS.includes(word));
  const changedOnly = words.length < allWords.length;
  let available = experimental
    ? SETTINGS_REGISTRY
    : SETTINGS_REGISTRY.filter((setting) => !setting.experimental);
  if (changedOnly) available = available.filter((setting) => changedIds?.has(setting.id));
  if (words.length === 0) return available;

  return available.filter((setting) => {
    // The category's name as the nav shows it, so typing it finds the category
    // even where it differs from the id ("Import & migration", #6399).
    const categoryLabel = CATEGORY_LABELS.get(setting.category) ?? "";
    const haystack = [
      setting.label,
      setting.description,
      setting.category,
      categoryLabel,
      ...setting.keywords,
    ].join(" ");
    return containsEveryWord(haystack, words);
  });
}

/** Each category's navigation group name, by category id. */
const GROUP_LABELS = new Map<string, string>(
  CATEGORY_GROUPS.flatMap((g) => g.categories.map((c) => [c, g.label] as const))
);

/** Whether `word` starts a word of `text` (both lower-case): "key" in "host keys". */
function startsAWord(text: string, word: string): boolean {
  return text.split(/[^a-z0-9]+/).some((part) => part.startsWith(word));
}

/**
 * What a whole-query match is worth, by where it matched (#8451): a page's
 * name beats a row's label beats a keyword, so a broad word opens on the page
 * it names ("update" on Updates, not on the plugin row that mentions updates).
 */
const MATCH_TIER = {
  /** The query is the page's or its nav group's name: "advanced", "updates". */
  pageName: 100,
  /** Every word starts a word of the page's name: "update" → Updates. */
  pageWords: 80,
  /** The query is the row's label. */
  label: 60,
  /** Every word starts a word of the row's label: "reset" → Reset all settings. */
  labelWords: 40,
  /** The query is one of the row's keywords. */
  keyword: 20,
} as const;

/** Whether every one of `words` starts a word of `text` (lower-case). */
function wordsStartWords(text: string, words: readonly string[]): boolean {
  return words.every((word) => startsAWord(text, word));
}

/**
 * How well `setting` matches the query words (#8404, #8451); higher is better,
 * 0 is no match. The best of {@link MATCH_TIER} the whole query reaches ranks
 * first: the page's or nav group's name ("advanced" → the Advanced group, not
 * the plugin gates that keep "advanced" as an old-home keyword), then a word of
 * the page's name, the row's label, a word of the label, and a keyword. Within
 * a tier each word adds what it matched: the start of a label word beats a
 * keyword, page or group name, which beats the description. A word found
 * nowhere means no match.
 */
export function settingMatchScore(setting: SettingDefinition, words: readonly string[]): number {
  if (words.length === 0) return 1;
  const label = setting.label.toLowerCase();
  const pageName = (CATEGORY_LABELS.get(setting.category) ?? "").toLowerCase();
  const groupName = (GROUP_LABELS.get(setting.category) ?? "").toLowerCase();
  const keywords = setting.keywords.map((k) => k.toLowerCase());
  const secondary = [...keywords, setting.category, label, pageName, groupName].join(" ");
  const description = setting.description.toLowerCase();

  let score = 0;
  for (const word of words) {
    if (startsAWord(label, word)) score += 3;
    else if (label.includes(word) || secondary.includes(word)) score += 2;
    else if (description.includes(word)) score += 1;
    else return 0;
  }
  const phrase = words.join(" ");
  if (phrase === pageName || phrase === groupName) return score + MATCH_TIER.pageName;
  if (wordsStartWords(pageName, words)) return score + MATCH_TIER.pageWords;
  if (phrase === label) return score + MATCH_TIER.label;
  if (wordsStartWords(label, words)) return score + MATCH_TIER.labelWords;
  if (keywords.includes(phrase)) return score + MATCH_TIER.keyword;
  return score;
}

/**
 * Whether the query names `setting` itself, not only mentions it (#8451): a
 * match on its page's name, its label or a whole keyword. A block that stands
 * for many rows (the shortcut table) shows in full only then; a passing match
 * ("reset" in "reset shortcuts") shows a way to the page instead.
 */
export function namesSetting(setting: SettingDefinition, query: string): boolean {
  const words = searchWords(query).filter((word) => !CHANGED_FILTER_WORDS.includes(word));
  return words.length === 0 || settingMatchScore(setting, words) >= MATCH_TIER.keyword;
}

/**
 * The settings a search shows (#8451): {@link filterSettings}, less those it
 * found only in their description while others match by label or keyword. So
 * "password" shows the password rows, not "Reset all settings", whose
 * description only says saved passwords stay. A query found only in
 * descriptions still shows those.
 */
export function searchSettings(
  query: string,
  options: SettingsFilterOptions = {}
): SettingDefinition[] {
  const matched = filterSettings(query, options);
  const words = searchWords(query).filter((word) => !CHANGED_FILTER_WORDS.includes(word));
  if (words.length === 0) return matched;
  // Each word found only in the description scores 1, so a description-only
  // match scores exactly the number of words.
  const descriptionOnly = (s: SettingDefinition) => settingMatchScore(s, words) <= words.length;
  if (matched.every(descriptionOnly)) return matched;
  return matched.filter((s) => !descriptionOnly(s));
}

/**
 * The categories with a matching setting, best match first (#8404): each
 * category ranks by its best-matching setting, ties keep navigation order. So
 * "reset" opens on Reset all settings, not on the shortcut table that only
 * mentions "reset shortcuts".
 */
export function rankMatchingCategories(
  query: string,
  options: SettingsFilterOptions = {}
): SettingsCategory[] {
  const words = searchWords(query).filter((word) => !CHANGED_FILTER_WORDS.includes(word));
  const best = new Map<SettingsCategory, number>();
  for (const setting of searchSettings(query, options)) {
    const score = settingMatchScore(setting, words);
    best.set(setting.category, Math.max(best.get(setting.category) ?? 0, score));
  }
  // Array.prototype.sort is stable, so equal scores keep CATEGORIES order.
  return CATEGORIES.map((c) => c.id)
    .filter((id) => best.has(id))
    .sort((a, b) => (best.get(b) ?? 0) - (best.get(a) ?? 0));
}

/**
 * Return the set of categories that contain at least one matching setting.
 */
export function getMatchingCategories(
  query: string,
  options: SettingsFilterOptions = {}
): Set<SettingsCategory> {
  const matched = filterSettings(query, options);
  return new Set(matched.map((s) => s.category));
}
