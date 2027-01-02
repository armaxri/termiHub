import { useState } from "react";
import { useServicesView } from "@/components/ServicesSidebar/servicesView";
import { useServicesAttention } from "@/components/ServicesSidebar/servicesAttention";
import { useAgentsAttention } from "@/components/Sidebar/agentAttention";
import { useAutomationsAttention } from "@/components/AutomationSidebar/automationsAttention";
import {
  AppWindow,
  BookOpen,
  FileText,
  Info,
  Keyboard,
  LayoutDashboard,
  Power,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
} from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { openReportProblem } from "@/components/Help/reportProblemStore";
import { useAppInfo } from "@/hooks/useAppInfo";
import { useMoveToWindowPicker } from "@/hooks/useMoveToWindowPicker";
import { openDocumentation, openReleaseNotes, runHelpAction } from "@/services/helpActions";
import { releaseNotesLabel } from "@/services/helpLinks";
import {
  openDiagnosticsExport,
  openLocalCrashReports,
} from "@/components/Diagnostics/diagnosticsDialogStore";
import { useAppStore } from "@/store/appStore";
import { openUpdatesPage } from "@/components/UpdateNotification/openUpdatesPage";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { OpenConnectionsModal } from "@/components/OpenConnections/OpenConnectionsModal";
import {
  AttentionMark,
  Tooltip,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuCheckboxItem,
  MenuItem,
  MenuLabel,
  MenuSeparator,
} from "@/components/ui";
import { useUpdateChip } from "@/components/StatusBar/useUpdateChip";
import { pluginsBadge, usePluginAttention } from "@/components/Plugins/pluginAttention";
import { appUpdateAttention } from "@/utils/attention";
import { getActionAccelerator } from "@/services/keybindings";
import { actionLabel, actionMenuEntry, actionTitle } from "@/services/actionLabel";
import { quitApp } from "@/services/quitApp";
import { isMac } from "@/utils/platform";
import { ActivityBarItem } from "./ActivityBarItem";
import { MoveAllTabsSubmenu } from "./MoveAllTabsSubmenu";
import { downMonitorLabel, useDownMonitorCount } from "@/components/NetworkTools/monitorDownAlerts";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  OPTIONAL_ITEMS,
  REQUIRED_ITEMS,
  isViewOffBySetting,
  viewAction,
  type ActivityBarItemDef,
} from "./activityBarItems";
import { LOGS_ITEM_KEY, computeActivityBarOverflow } from "./activityBarOverflow";
import { ActivityBarMore, type MoreViewEntry } from "./ActivityBarMore";
import { useBarLength } from "./useBarLength";
import type { AttentionTone } from "@/utils/attention";
import { handleRovingGroupKey } from "@/utils/rovingTablist";
import "./ActivityBar.css";

const EMPTY_HIDDEN_VIEWS: string[] = [];

/** Every item of the bar, in order: the views, then Log viewer and Settings. */
const ITEM_SELECTOR = ".activity-bar__item";
/** Why a required view's check box in the bar's menu is off (#9283). */
const ALWAYS_SHOWN_REASON = "Always shown: this view can't be hidden";
/** Roving keys of the two items below the views. */
const LOGS_KEY = LOGS_ITEM_KEY;
const MORE_KEY = "more";
const SETTINGS_KEY = "settings";

/** An item's attention badge, as {@link ActivityBarItem} takes it. */
interface ItemBadge {
  badge: number;
  badgeLabel: string;
  badgeTone: AttentionTone;
}

/** The bar item's test id, which its "More views" row keeps (#8762). */
function itemTestId(label: string): string {
  return `activity-bar-${label.toLowerCase().replace(/\s+/g, "-")}`;
}

interface ActivityBarProps {
  horizontal?: boolean;
}

export function ActivityBar({ horizontal }: ActivityBarProps) {
  // The Services sidebar opens it, too (#6028).
  const connectionsModalOpen = useServicesView((s) => s.openConnections);
  const setConnectionsModalOpen = useServicesView((s) => s.setOpenConnections);
  const sidebarView = useAppStore((s) => s.sidebarView);
  // Collapsed, or a narrow window's drawer closed (#8770): no item is active.
  const sidebarHidden = useAppStore((s) => !sidebarShown(s));
  const setSidebarView = useAppStore((s) => s.setSidebarView);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const openLogViewerTab = useAppStore((s) => s.openLogViewerTab);
  const openOverlayView = useAppStore((s) => s.openOverlayView);
  const openNewWindow = useAppStore((s) => s.openNewWindow);
  // macOS quits from its app menu (Cmd+Q), #7187.
  const showQuit = !isMac();
  const setShortcutsOverlayOpen = useAppStore((s) => s.setShortcutsOverlayOpen);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const activityBarPosition = useAppStore((s) => s.layoutConfig.activityBarPosition);
  const hiddenActivityBarViews = useAppStore(
    (s) => s.layoutConfig.hiddenActivityBarViews ?? EMPTY_HIDDEN_VIEWS
  );
  const setLayoutDialogOpen = useAppStore((s) => s.setLayoutDialogOpen);
  const toggleActivityBarView = useAppStore((s) => s.toggleActivityBarView);
  const showRecentSessions = useProjectedSettings().showRecentSessions;
  const appInfo = useAppInfo();
  // Monitors that went down and were not opened yet (#6829).
  const downMonitors = useDownMonitorCount();
  // One attention vocabulary (#6901): a count badge for what waits inside a
  // view, the gear's dot for an app-level step (an update, a restart).
  // Plugins that failed, crashed, are blocked or have an update: the same
  // plugins and tone as the status-bar plugins chip (#9853).
  const pluginsAttention = pluginsBadge(usePluginAttention());
  // Services in error, offline or waiting, not yet seen (#7091).
  const servicesAttention = useServicesAttention();
  // Remote agents whose connection failed, not yet seen (#7128).
  const agentsAttention = useAgentsAttention();
  // Runs that failed while unseen, and blocked schedules (#9496).
  const automationsAttention = useAutomationsAttention();
  const appAttention = appUpdateAttention(useUpdateChip());
  const settingsName = appAttention ? `Settings, ${appAttention.label.toLowerCase()}` : "Settings";

  const availableOptionalItems = OPTIONAL_ITEMS.filter(
    (item) => !isViewOffBySetting(item.view, { showRecentSessions })
  );
  const visibleItems = [...REQUIRED_ITEMS, ...availableOptionalItems].filter(
    (item) => !hiddenActivityBarViews.includes(item.view)
  );

  // Items the bar has no room for move into "More views" (#8762): the window
  // is short (Transfers open, a large interface size). Connections and the
  // active view always stay, and so does the gear.
  const bar = useBarLength(horizontal ?? false);
  const overflow = computeActivityBarOverflow({
    keys: [...visibleItems.map((item) => item.view), LOGS_KEY],
    available: bar.length,
    itemSize: bar.itemSize,
    pinned: [...REQUIRED_ITEMS.map((item) => item.view), sidebarView],
  });
  const shownItems = visibleItems.filter((item) => overflow.shown.includes(item.view));
  const logsShown = overflow.shown.includes(LOGS_KEY);
  const badgeOf = (view: ActivityBarItemDef["view"]): ItemBadge | undefined => {
    if (view === "connections" && agentsAttention)
      return {
        badge: agentsAttention.count,
        badgeLabel: agentsAttention.label,
        badgeTone: agentsAttention.tone,
      };
    if (view === "network-tools")
      return {
        badge: downMonitors,
        badgeLabel: downMonitorLabel(downMonitors),
        badgeTone: "error",
      };
    if (view === "services" && servicesAttention)
      return {
        badge: servicesAttention.count,
        badgeLabel: servicesAttention.label,
        badgeTone: servicesAttention.tone,
      };
    if (view === "automations" && automationsAttention)
      return {
        badge: automationsAttention.count,
        badgeLabel: automationsAttention.label,
        badgeTone: automationsAttention.tone,
      };
    if (view === "plugins" && pluginsAttention)
      return {
        badge: pluginsAttention.count,
        badgeLabel: pluginsAttention.label,
        badgeTone: pluginsAttention.tone,
      };
    return undefined;
  };
  const moreEntries: MoreViewEntry[] = overflow.hidden.map((key) => {
    if (key === LOGS_KEY)
      return {
        key,
        icon: FileText,
        ...actionMenuEntry("log-viewer"),
        testId: "activity-bar-logs",
        onSelect: openLogViewerTab,
      };
    const item = visibleItems.find((i) => i.view === key)!;
    return {
      key,
      icon: item.icon,
      // The view's own name, as its bar item has it, with its command's key (#9777).
      ...actionMenuEntry(viewAction(item.view)),
      label: item.label,
      testId: itemTestId(item.label),
      ...badgeOf(item.view),
      onSelect: () => setSidebarView(item.view),
    };
  });

  // One Tab stop (#8594): the arrow keys move between the items, Home/End jump.
  // The stop is the item with focus while the focus is in the bar, else the
  // active view (the first item while the sidebar is collapsed), so Tab and
  // Shift+Tab cross the bar in one press and come back to the active view.
  const rovingKeys = [
    ...shownItems.map((item) => item.view),
    ...(logsShown ? [LOGS_KEY] : []),
    ...(moreEntries.length > 0 ? [MORE_KEY] : []),
    SETTINGS_KEY,
  ];
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  // Open windows for "Move all tabs to window ▸" (#8698), read as the gear menu opens.
  const { windows, refreshOnOpen: refreshWindowsOnOpen } = useMoveToWindowPicker();
  const activeKey = sidebarHidden
    ? undefined
    : visibleItems.find((i) => i.view === sidebarView)?.view;
  const stopKey =
    (focusedKey !== null && rovingKeys.includes(focusedKey) ? focusedKey : undefined) ??
    activeKey ??
    rovingKeys[0];
  const tabIndexOf = (key: string) => (key === stopKey ? 0 : -1);
  const onBarFocus = (e: React.FocusEvent<HTMLElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
    const index = items.indexOf(e.target as HTMLElement);
    if (index >= 0) setFocusedKey(rovingKeys[index] ?? null);
  };
  const onBarBlur = (e: React.FocusEvent<HTMLElement>) => {
    const next = e.relatedTarget as Node | null;
    if (!next || !e.currentTarget.contains(next)) setFocusedKey(null);
  };
  const onBarKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    handleRovingGroupKey(e, ITEM_SELECTOR, horizontal ? "horizontal" : "vertical");
  };

  return (
    <ContextMenuRoot>
      <ContextMenuTrigger asChild>
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a roving group (#8594): focus lives on its item buttons, and the landmark catches their arrow keys and focus moves */}
        <nav
          ref={bar.ref}
          aria-label="Activity bar"
          data-testid="activity-bar"
          className={`activity-bar${activityBarPosition === "right" ? " activity-bar--right" : ""}${horizontal ? " activity-bar--horizontal" : ""}`}
          onFocus={onBarFocus}
          onBlur={onBarBlur}
          onKeyDown={onBarKeyDown}
        >
          <div className="activity-bar__top">
            {shownItems.map((item) => (
              <ActivityBarItem
                key={item.view}
                icon={item.icon}
                iconName={item.iconName}
                label={item.label}
                view={item.view}
                action={viewAction(item.view)}
                isActive={sidebarView === item.view && !sidebarHidden}
                tabIndex={tabIndexOf(item.view)}
                onClick={() => setSidebarView(item.view)}
                {...badgeOf(item.view)}
              />
            ))}
          </div>
          <div className="activity-bar__bottom">
            {logsShown && (
              <Tooltip content={actionTitle("log-viewer")} side={horizontal ? "bottom" : "right"}>
                <button
                  className="activity-bar__item"
                  aria-label={actionLabel("log-viewer")}
                  data-testid="activity-bar-logs"
                  tabIndex={tabIndexOf(LOGS_KEY)}
                  data-icon="file-text"
                  onClick={openLogViewerTab}
                >
                  {/* A file of text lines: the conventional log glyph (#5848). */}
                  <FileText size={ICON_SIZE.xl} strokeWidth={1.5} />
                </button>
              </Tooltip>
            )}
            <ActivityBarMore
              entries={moreEntries}
              horizontal={horizontal}
              tabIndex={tabIndexOf(MORE_KEY)}
            />
            <DropdownMenuRoot onOpenChange={refreshWindowsOnOpen}>
              <Tooltip content={settingsName} side={horizontal ? "bottom" : "right"}>
                <DropdownMenuTrigger asChild>
                  <button
                    className="activity-bar__item"
                    aria-label={settingsName}
                    data-testid="activity-bar-settings"
                    tabIndex={tabIndexOf(SETTINGS_KEY)}
                    data-icon="settings"
                  >
                    <Settings size={ICON_SIZE.xl} strokeWidth={1.5} />
                    {appAttention && (
                      <AttentionMark
                        tone={appAttention.tone}
                        className="activity-bar__dot"
                        testId="activity-bar-settings-dot"
                      />
                    )}
                  </button>
                </DropdownMenuTrigger>
              </Tooltip>
              <DropdownMenuContent
                side={horizontal ? "bottom" : "right"}
                align="end"
                sideOffset={4}
              >
                <MenuItem
                  onSelect={() => openSettingsTab()}
                  data-testid="settings-menu-open"
                  shortcut={getActionAccelerator("open-settings")}
                >
                  <Settings size={ICON_SIZE.sm} />
                  {actionLabel("open-settings")}
                </MenuItem>
                <MenuItem
                  onSelect={() => setLayoutDialogOpen(true)}
                  data-testid="settings-menu-customize-layout"
                  shortcut={getActionAccelerator("customize-layout")}
                >
                  <LayoutDashboard size={ICON_SIZE.sm} />
                  {actionLabel("customize-layout")}
                </MenuItem>
                <MenuItem
                  onSelect={() => setConnectionsModalOpen(true)}
                  data-testid="settings-menu-open-connections"
                  shortcut={getActionAccelerator("open-connections")}
                >
                  <MEANING_ICONS.openConnections size={ICON_SIZE.sm} />
                  {actionLabel("open-connections")}
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  onSelect={openUpdatesPage}
                  data-testid="settings-menu-updates"
                  shortcut={getActionAccelerator("updates")}
                >
                  <RefreshCw size={ICON_SIZE.sm} />
                  {actionLabel("updates")}
                  {appAttention && (
                    <AttentionMark
                      tone={appAttention.tone}
                      className="activity-bar__menu-dot"
                      testId="updates-menu-dot"
                      label={appAttention.label}
                    />
                  )}
                </MenuItem>
                <MenuSeparator />
                {/* Help (#6900): where to read, what changed, where to report. The
                    reporting tools sit together here (#7020, #10198): Log viewer, Crash reports, Export
                    diagnostics, Report a problem. */}
                <MenuLabel data-testid="settings-menu-help-label">Help</MenuLabel>
                {/* The palette is the app's index (#6158); a visible route to it,
                    with its live binding, so it is found without the shortcut (#7199). */}
                <MenuItem
                  onSelect={() => setCommandPaletteOpen(true)}
                  data-testid="settings-menu-command-palette"
                  shortcut={getActionAccelerator("command-palette")}
                >
                  <Search size={ICON_SIZE.sm} />
                  {actionLabel("command-palette")}
                </MenuItem>
                <MenuItem
                  onSelect={() => setShortcutsOverlayOpen(true)}
                  data-testid="settings-menu-shortcuts"
                  shortcut={getActionAccelerator("show-shortcuts")}
                >
                  <Keyboard size={ICON_SIZE.sm} />
                  {actionLabel("show-shortcuts")}
                </MenuItem>
                <MenuItem
                  onSelect={() => runHelpAction(openDocumentation)}
                  opensExternal
                  data-testid="settings-menu-docs"
                  shortcut={getActionAccelerator("documentation")}
                >
                  <BookOpen size={ICON_SIZE.sm} />
                  {actionLabel("documentation")}
                </MenuItem>
                <MenuItem
                  onSelect={() => runHelpAction(() => openReleaseNotes(appInfo))}
                  opensExternal
                  data-testid="settings-menu-release-notes"
                  shortcut={getActionAccelerator("release-notes")}
                >
                  <ScrollText size={ICON_SIZE.sm} />
                  {releaseNotesLabel(appInfo)}
                </MenuItem>
                <MenuItem
                  onSelect={openLogViewerTab}
                  data-testid="settings-menu-log-viewer"
                  shortcut={getActionAccelerator("log-viewer")}
                >
                  <FileText size={ICON_SIZE.sm} />
                  {actionLabel("log-viewer")}
                </MenuItem>
                {/* Every crash report termiHub keeps (#10198). */}
                <MenuItem
                  onSelect={openLocalCrashReports}
                  data-testid="settings-menu-crash-reports"
                  shortcut={getActionAccelerator("crash-reports")}
                >
                  <MEANING_ICONS.crashReports size={ICON_SIZE.sm} />
                  {actionLabel("crash-reports")}
                </MenuItem>
                <MenuItem
                  onSelect={() => openDiagnosticsExport()}
                  data-testid="settings-menu-export-diagnostics"
                  shortcut={getActionAccelerator("export-diagnostics")}
                >
                  <MEANING_ICONS.exportDiagnostics size={ICON_SIZE.sm} />
                  {actionLabel("export-diagnostics")}
                </MenuItem>
                <MenuItem
                  onSelect={openReportProblem}
                  data-testid="settings-menu-report-problem"
                  shortcut={getActionAccelerator("report-problem")}
                >
                  <MEANING_ICONS.reportProblem size={ICON_SIZE.sm} />
                  {actionLabel("report-problem")}
                </MenuItem>
                <MenuItem
                  onSelect={() => openOverlayView("about")}
                  data-testid="settings-menu-about"
                  shortcut={getActionAccelerator("about")}
                >
                  <Info size={ICON_SIZE.sm} />
                  {actionLabel("about")}
                </MenuItem>
                <MenuSeparator />
                {/* Windows/Linux have no app menu (#7187): the gear menu is where
                    a second window opens and where every window quits at once. */}
                <MenuItem
                  onSelect={() => void openNewWindow()}
                  data-testid="settings-menu-new-window"
                  shortcut={getActionAccelerator("new-window")}
                >
                  <AppWindow size={ICON_SIZE.sm} />
                  {actionLabel("new-window")}
                </MenuItem>
                <MoveAllTabsSubmenu windows={windows} />
                {showQuit && (
                  <MenuItem
                    onSelect={quitApp}
                    data-testid="settings-menu-quit"
                    shortcut={getActionAccelerator("quit-app")}
                  >
                    <Power size={ICON_SIZE.sm} />
                    {actionLabel("quit-app")}
                  </MenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenuRoot>
          </div>
        </nav>
      </ContextMenuTrigger>
      <ContextMenuContent data-testid="activity-bar-context-menu">
        <MenuLabel>Activity bar</MenuLabel>
        <MenuSeparator />
        {REQUIRED_ITEMS.map((item) => (
          <MenuCheckboxItem
            key={item.view}
            checked
            disabledReason={ALWAYS_SHOWN_REASON}
            data-testid={`activity-bar-context-toggle-${item.view}`}
          >
            {item.label}
          </MenuCheckboxItem>
        ))}
        {availableOptionalItems.map((item) => {
          const isVisible = !hiddenActivityBarViews.includes(item.view);
          return (
            <MenuCheckboxItem
              key={item.view}
              checked={isVisible}
              onCheckedChange={() => toggleActivityBarView(item.view)}
              data-testid={`activity-bar-context-toggle-${item.view}`}
            >
              {item.label}
            </MenuCheckboxItem>
          );
        })}
      </ContextMenuContent>
      <OpenConnectionsModal open={connectionsModalOpen} onOpenChange={setConnectionsModalOpen} />
    </ContextMenuRoot>
  );
}
