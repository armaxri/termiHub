/**
 * Palette commands without a key binding (#6158): the gear menu's items, the
 * activity bar's views and New connection…, so everything the gear menu and
 * the activity bar reach can be found and run from the palette.
 *
 * Settings and Keyboard shortcuts are left out here: their key-bound commands
 * already offer them. So is Services, which has its own "Show services".
 * The gear menu's Help group adds Documentation, Release notes and Report a
 * problem (#6900). Each network tool the Network tools view opens has an
 * entry of its own (#7089), so "ping", "dns" or "port" finds the tool.
 * The transfer view and the Transfers panel have entries too (#7099).
 */
import {
  ArrowDownUp,
  Bell,
  BookOpen,
  Bug,
  Columns2,
  FileArchive,
  FileText,
  Info,
  LayoutDashboard,
  type LucideIcon,
  Plus,
  Puzzle,
  RefreshCw,
  ScrollText,
} from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { openDiagnosticsExport } from "@/components/Diagnostics/diagnosticsDialogStore";
import { openNotificationHistory } from "@/components/ui/Toast/toastHistory";
import { useServicesView } from "@/components/ServicesSidebar/servicesView";
import {
  OPTIONAL_ITEMS,
  REQUIRED_ITEMS,
  isViewOffBySetting,
} from "@/components/ActivityBar/activityBarItems";
import { openReportProblem } from "@/components/Help/reportProblemStore";
import { openDocumentation, openReleaseNotes, runHelpAction } from "@/services/helpActions";
import { useAppStore } from "@/store/appStore";
import { showSidebarView } from "@/services/sidebarFocus";
import { currentSettingsView } from "@/store/settingsBridge";
import { currentPluginUpdateCount } from "@/plugins/usePluginUpdateCount";
import { NETWORK_TOOL_ICON } from "@/components/NetworkTools/networkToolIcon";
import { NETWORK_TOOL_QUICK_ACTIONS } from "@/utils/networkToolActions";
import { openTransferViewForActiveTab, showTransfers } from "@/utils/connectionFileActions";
import { workspaceCommands } from "@/services/workspaceCommands";

/** A palette command that has no key binding. */
export interface AppCommand {
  id: string;
  label: string;
  icon: LucideIcon;
  /** What else the palette finds it by; never shown. */
  aliases?: readonly string[];
  run: () => void;
}

/** The views whose key-bound command already shows them. */
const VIEWS_WITH_THEIR_OWN_COMMAND = new Set<string>(["services"]);

/** The gear menu's items that have no key binding, in its order. */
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
      run: () => store().openOverlayView("updates"),
    },
    {
      id: "export-diagnostics",
      label: "Export diagnostics…",
      icon: FileArchive,
      run: () => openDiagnosticsExport(),
    },
    {
      id: "documentation",
      label: "Documentation",
      icon: BookOpen,
      run: () => runHelpAction(openDocumentation),
    },
    {
      id: "release-notes",
      label: "Release notes for this version",
      icon: ScrollText,
      run: () => runHelpAction(() => openReleaseNotes()),
    },
    {
      id: "report-problem",
      label: "Report a problem…",
      icon: Bug,
      run: () => openReportProblem(),
    },
    {
      id: "about",
      label: "About termiHub",
      icon: Info,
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
      id: `show-view-${item.view}`,
      label: `Show ${item.label.toLowerCase()}`,
      icon: item.icon,
      run: () => showSidebarView(item.view),
    }));
}

/**
 * "Review plugin updates" while a plugin update waits (#6901): opens the
 * Plugins view, where each plugin with an update carries the amber dot.
 */
function pluginUpdateCommands(): AppCommand[] {
  const count = currentPluginUpdateCount();
  if (count === 0) return [];
  return [
    {
      id: "review-plugin-updates",
      label: `Review ${count} plugin ${count === 1 ? "update" : "updates"}`,
      icon: Puzzle,
      run: () => showSidebarView("plugins"),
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

/** Every palette command without a key binding. */
export function buildAppCommands(): AppCommand[] {
  return [
    {
      id: "new-connection",
      label: "New connection…",
      icon: Plus,
      run: () => useAppStore.getState().openConnectionEditorTab("new"),
    },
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
