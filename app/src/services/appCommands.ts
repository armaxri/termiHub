/**
 * Palette commands that ship without a key (#6158): the gear menu's items, the
 * activity bar's views and New connection…, so everything the gear menu and
 * the activity bar reach can be found and run from the palette. Each is
 * bindable in Settings ▸ Keyboard (#9478).
 *
 * Settings and Keyboard shortcuts are left out here: their key-bound commands
 * already offer them. So is Services, which has its own "Show services".
 * The gear menu's Help group adds Documentation, Release notes and Report a
 * problem (#6900). Each network tool the Network tools view opens has an
 * entry of its own (#7089), so "ping", "dns" or "port" finds the tool.
 * The transfer view and the Transfers panel have entries too (#7099).
 * The start screen's "Import from another tool…" and "Restore from backup…"
 * have entries too (#8535); like every one-time action they open Settings.
 * Recent sessions' Quick connect… has one too (#10100).
 */
import {
  ArrowDownUp,
  Bell,
  BookOpen,
  Columns2,
  FileText,
  Info,
  LayoutDashboard,
  type LucideIcon,
  Puzzle,
  RefreshCw,
  ScrollText,
} from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { GENERIC_UNAVAILABLE } from "@/components/CommandPalette/paletteEntry";
import { openUpdatesPage } from "@/components/UpdateNotification/openUpdatesPage";
import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";
import { IMPORT_FROM_TOOL_ANCHOR } from "@/components/Settings/settingsAnchors";
import {
  openDiagnosticsExport,
  openLocalCrashReports,
} from "@/components/Diagnostics/diagnosticsDialogStore";
import { openNotificationHistory } from "@/components/ui/Toast/toastHistory";
import { useServicesView } from "@/components/ServicesSidebar/servicesView";
import {
  OPTIONAL_ITEMS,
  REQUIRED_ITEMS,
  isViewOffBySetting,
  viewAction,
} from "@/components/ActivityBar/activityBarItems";
import { openReportProblem } from "@/components/Help/reportProblemStore";
import {
  QUICK_CONNECT_LABEL,
  openQuickConnect,
} from "@/components/RecentSessionsSidebar/quickConnectRequest";
import { openDocumentation, openReleaseNotes, runHelpAction } from "@/services/helpActions";
import { useAppStore } from "@/store/appStore";
import { showSidebarView } from "@/services/sidebarFocus";
import { currentSettingsView } from "@/store/settingsBridge";
import { currentFirstPluginUpdate, currentPluginUpdateCount } from "@/plugins/usePluginUpdateCount";
import { showPlugin } from "@/components/Plugins/showPlugin";
import { NETWORK_TOOL_ICON } from "@/components/NetworkTools/networkToolIcon";
import { NETWORK_TOOL_QUICK_ACTIONS } from "@/utils/networkToolActions";
import { openTransferViewForActiveTab, showTransfers } from "@/utils/connectionFileActions";
import {
  LEAVE_WORKSPACE_ALIASES,
  LEAVE_WORKSPACE_UNAVAILABLE,
  workspaceCommands,
} from "@/services/workspaceCommands";

/** A palette command that ships without a key; its binding is in `APP_COMMAND_BINDINGS`. */
export interface AppCommand {
  id: string;
  label: string;
  icon: LucideIcon;
  /** What else the palette finds it by; never shown. */
  aliases?: readonly string[];
  /** It opens the browser: its row draws the shared external mark (#9137). */
  opensExternal?: boolean;
  run: () => void;
}

/** The views whose key-bound command already shows them. */
const VIEWS_WITH_THEIR_OWN_COMMAND = new Set<string>(["services"]);

/** The gear menu's items that ship without a key, in its order. */
function gearCommands(): AppCommand[] {
  const store = () => useAppStore.getState();
  return [
    {
      id: "customize-layout",
      label: "Customize layout…",
      icon: LayoutDashboard,
      run: () => store().setLayoutDialogOpen(true),
    },
    {
      id: "open-connections",
      label: "Open connections",
      icon: MEANING_ICONS.openConnections,
      run: () => useServicesView.getState().setOpenConnections(true),
    },
    {
      id: "updates",
      label: "Updates",
      icon: RefreshCw,
      // Updates has one home, Settings ▸ Updates (#9373).
      run: openUpdatesPage,
    },
    {
      id: "export-diagnostics",
      label: "Export diagnostics…",
      icon: MEANING_ICONS.exportDiagnostics,
      run: () => openDiagnosticsExport(),
    },
    {
      // This computer's crash reports (#10198), as an agent's are (#9170).
      id: "crash-reports",
      label: "Crash reports…",
      icon: MEANING_ICONS.crashReports,
      run: openLocalCrashReports,
    },
    {
      id: "documentation",
      label: "Documentation",
      icon: BookOpen,
      aliases: ["Help", "Docs", "Manual", "Guide"],
      opensExternal: true,
      run: () => runHelpAction(openDocumentation),
    },
    {
      id: "release-notes",
      label: "Release notes for this version",
      icon: ScrollText,
      aliases: ["Changelog", "What's new"],
      opensExternal: true,
      run: () => runHelpAction(() => openReleaseNotes()),
    },
    {
      id: "report-problem",
      label: "Report a problem…",
      icon: MEANING_ICONS.reportProblem,
      aliases: ["Bug", "Feedback", "Issue"],
      run: () => openReportProblem(),
    },
    {
      id: "about",
      label: "About termiHub",
      icon: Info,
      aliases: ["Version"],
      run: () => store().openOverlayView("about"),
    },
    {
      id: "log-viewer",
      label: "Log viewer",
      icon: FileText,
      run: () => store().openLogViewerTab(),
    },
  ];
}

/** "Show …" for each activity bar view a setting has not turned off. */
function viewCommands(): AppCommand[] {
  const settings = currentSettingsView();
  return [...REQUIRED_ITEMS, ...OPTIONAL_ITEMS]
    .filter((item) => !VIEWS_WITH_THEIR_OWN_COMMAND.has(item.view))
    .filter((item) => !isViewOffBySetting(item.view, settings))
    .map((item) => ({
      id: viewAction(item.view),
      label: `Show ${item.label.toLowerCase()}`,
      icon: item.icon,
      run: () => showSidebarView(item.view),
    }));
}

/**
 * "Review plugin updates" while a plugin update waits (#6901): shows the first
 * plugin with an update (#9843), so its detail panel's Download & install… is
 * one step away.
 */
function pluginUpdateCommands(): AppCommand[] {
  const count = currentPluginUpdateCount();
  if (count === 0) return [];
  return [
    {
      id: "review-plugin-updates",
      label: `Review ${count} plugin ${count === 1 ? "update" : "updates"}`,
      icon: Puzzle,
      run: () => {
        const pluginId = currentFirstPluginUpdate();
        if (pluginId) showPlugin(pluginId);
        else showSidebarView("plugins");
      },
    },
  ];
}

/**
 * "Ping host…", "Port check…", … (#7089): the Network tools view's quick
 * actions, each opening its tool's tab the way the view's button does.
 */
function networkToolCommands(): AppCommand[] {
  return NETWORK_TOOL_QUICK_ACTIONS.map(({ tool, label, words }) => ({
    id: `network-tool-${tool}`,
    label,
    icon: NETWORK_TOOL_ICON[tool],
    aliases: [...words, "Network tools"],
    run: () => useAppStore.getState().openNetworkDiagnosticTab(tool),
  }));
}

/**
 * The dual-pane transfer view and the docked Transfers panel (#7099), which
 * had no way in but the File browser's ⋯ menu and the status bar.
 */
function transferCommands(): AppCommand[] {
  return [
    {
      id: "open-transfer-view",
      label: "Open transfer view…",
      icon: Columns2,
      aliases: ["Dual pane", "Two panes", "Copy files between", "Upload", "Download", "SFTP"],
      run: openTransferViewForActiveTab,
    },
    {
      id: "show-transfers",
      label: "Show transfers",
      icon: ArrowDownUp,
      aliases: ["Transfer queue", "Uploads", "Downloads", "File transfers"],
      run: showTransfers,
    },
  ];
}

/**
 * The start screen's ways to bring data in (#8535), with its labels and glyphs (#8537):
 * Settings ▸ Import & migration ▸ From another tool, and Settings ▸ Backup &
 * restore, where one-time actions live.
 */
function importCommands(): AppCommand[] {
  const store = () => useAppStore.getState();
  return [
    {
      id: "import-from-tool",
      label: FIRST_STEP_ACTIONS.importFromTool.commandLabel,
      icon: FIRST_STEP_ACTIONS.importFromTool.icon,
      aliases: ["Import", "Migrate", "MobaXterm", "PuTTY", "ssh config", "CSV"],
      run: () => store().openSettingsTab({ category: "import", section: IMPORT_FROM_TOOL_ANCHOR }),
    },
    {
      id: "restore-backup",
      label: FIRST_STEP_ACTIONS.restoreFromBackup.commandLabel,
      icon: FIRST_STEP_ACTIONS.restoreFromBackup.icon,
      aliases: ["Restore", "Backup", "Move to a new computer"],
      run: () => store().openSettingsTab({ category: "backup" }),
    },
  ];
}

/** New connection…, the first step every start surface leads with. */
function newConnectionCommand(): AppCommand {
  return {
    id: "new-connection",
    label: FIRST_STEP_ACTIONS.newConnection.commandLabel,
    icon: FIRST_STEP_ACTIONS.newConnection.icon,
    // What a connection can be, so "ssh" or "serial" finds it (#8536).
    aliases: ["SSH", "Telnet", "Serial", "RDP", "VNC", "Host", "Server", "Add connection"],
    run: () => useAppStore.getState().openConnectionEditorTab("new"),
  };
}

/**
 * Quick connect… (#10100): Recent sessions' quick-connect field, focused, so
 * a host one has not saved is one command (or key) away. Offered while the
 * Recent sessions view is not turned off, as its "Show recent sessions" is.
 */
function quickConnectCommands(): AppCommand[] {
  if (isViewOffBySetting("recent-sessions", currentSettingsView())) return [];
  return [quickConnectCommand()];
}

function quickConnectCommand(): AppCommand {
  return {
    id: "quick-connect",
    label: QUICK_CONNECT_LABEL,
    icon: MEANING_ICONS.connect,
    aliases: ["SSH", "Connect to host", "user@host", "Connect once", "Unsaved connection"],
    run: openQuickConnect,
  };
}

/**
 * Every app command's search words, by id, whether or not it is offered now
 * (#9478): Settings ▸ Keyboard finds its row by them, as the palette does.
 */
let aliasesById: ReadonlyMap<string, readonly string[]> | null = null;

/** The search words of the app command `id`; none for any other action. */
export function appCommandAliases(id: string): readonly string[] {
  if (aliasesById === null) {
    const all = [
      newConnectionCommand(),
      quickConnectCommand(),
      ...importCommands(),
      ...networkToolCommands(),
      ...transferCommands(),
      ...gearCommands(),
    ];
    aliasesById = new Map([
      ...all.map((command) => [command.id, command.aliases ?? []] as const),
      ["leave-workspace", LEAVE_WORKSPACE_ALIASES],
    ]);
  }
  return aliasesById.get(id) ?? [];
}

/**
 * Every app command the palette offers now. Each is also a key binding with no
 * default (#9478), so the palette shows the key a user bound to it.
 */
export function buildAppCommands(): AppCommand[] {
  return [
    newConnectionCommand(),
    ...quickConnectCommands(),
    ...importCommands(),
    ...viewCommands(),
    ...networkToolCommands(),
    ...transferCommands(),
    ...pluginUpdateCommands(),
    ...workspaceCommands(),
    ...gearCommands(),
    // The status bar bell's panel (#6904), for keyboard users.
    {
      id: "recent-notifications",
      label: "Recent notifications",
      icon: Bell,
      run: openNotificationHistory,
    },
  ];
}

/** Why "Show <view>" is not offered: a setting turned the view off. */
const VIEW_TURNED_OFF = "This view is turned off in Settings";

/**
 * Why the palette does not offer the app command `id` now (#9653), or `null`
 * while it does. The one availability check of an app command: the palette
 * lists it only while this is `null`, and a key bound to it says this reason
 * instead of doing nothing.
 */
export function appCommandUnavailableReason(id: string): string | null {
  if (buildAppCommands().some((command) => command.id === id)) return null;
  if (id === "leave-workspace") return LEAVE_WORKSPACE_UNAVAILABLE;
  if (id === "review-plugin-updates") return "No plugin updates waiting";
  if (id.startsWith("show-view-") || id === "quick-connect") return VIEW_TURNED_OFF;
  return GENERIC_UNAVAILABLE;
}
