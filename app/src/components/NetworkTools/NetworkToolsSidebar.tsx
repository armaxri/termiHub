import { useCallback, useMemo, useRef } from "react";
import "@/components/ServiceListItem/ServiceListItem.css";
import "./NetworkTools.css";
import { FolderPlus, Plus } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import type { HttpMonitorState } from "@/types/network";
import { SidebarSearch, type ToolbarMenuEntry } from "@/components/ui";
import { folderTreeMenuEntries } from "@/components/Sidebar/FolderTreeMenu";
import { t } from "@/i18n/catalog";
import { useMonitorFolderRequest } from "./monitorFolders";
import { itemMatchesQuery, useListFilter, type ListFilterFields } from "@/hooks/useListFilter";
import { searchCountLabel, searchHit } from "@/utils/searchHighlight";
import { useMonitorDelete, useShownMonitors } from "./monitorDelete";
import { rescueMonitorFocus } from "./monitorDeleteFocus";
import { openMonitor, openNewMonitor } from "./monitorShowRequest";
import { monitorRowName } from "./monitorRow";
import { MonitorsSection } from "./MonitorsSection";
import { QuickAction } from "./NetworkQuickAction";
import { NETWORK_SECTIONS, QUICK_CONTENT_ID } from "./networkSidebarSections";
import { SidebarSectionHeader } from "@/components/Sidebar/SidebarSectionHeader";
import {
  sectionOpen,
  useSidebarSection,
  useSidebarSections,
} from "@/components/Sidebar/sidebarSections";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  NETWORK_TOOL_QUICK_ACTIONS,
  type NetworkToolQuickAction,
} from "@/utils/networkToolActions";

/**
 * Searchable text of a monitor (#8161): the name its row shows and its web
 * address. Module-level so the shared list search's memo stays stable.
 */
const monitorSearchFields: ListFilterFields<HttpMonitorState> = (monitor) => [
  monitorRowName(monitor),
  monitor.config.url,
];

/**
 * Searchable text of a launcher (#8342): its label and the other names the
 * command palette finds it by, so "dns" or "netstat" finds its tool here too.
 */
const launcherSearchFields: ListFilterFields<NetworkToolQuickAction> = (action) => [
  action.label,
  ...action.words,
];

/**
 * Sidebar panel for the Network Tools activity bar entry.
 *
 * Shows the tool launchers and the HTTP monitors. The one sidebar search sits
 * above both and filters both (#8342): the launchers by name, the monitors by
 * name and web address (#8161). Open ports is a launcher like the others: it
 * runs on this computer or on an agent, so it has no "This computer" section.
 */
export function NetworkToolsSidebar() {
  // A deleted monitor is gone from the list at once; Undo brings it back (#6831).
  const httpMonitors = useShownMonitors(useAppStore((s) => s.httpMonitors));
  // The one sidebar search (#8161), over the monitors in the user's order.
  const {
    query,
    setQuery: setFilterQuery,
    filtered: shownMonitors,
    hitOf: monitorHitOf,
  } = useListFilter(httpMonitors, monitorSearchFields);
  // The same query filters the launchers (#8342).
  const searching = query.trim() !== "";
  const shownLaunchers = useMemo(
    () =>
      NETWORK_TOOL_QUICK_ACTIONS.filter((action) =>
        itemMatchesQuery(action, launcherSearchFields, query.trim())
      ),
    [query]
  );
  // Each section the search filtered to zero hides (#8175); Monitors also
  // hides its "No monitors yet" while a search runs.
  const monitorsHidden = searching && shownMonitors.length === 0;
  const launchersHidden = shownLaunchers.length === 0;
  const nothingMatches = monitorsHidden && launchersHidden;
  // One count over both sections (#8570), as the one search filters both.
  const countLabel = searchCountLabel(query, shownMonitors.length + shownLaunchers.length);
  // The sections fold like every view's and keep their state in the one
  // sections store (#8162).
  const quickSection = useSidebarSection(NETWORK_SECTIONS.quick);
  const monitorsSection = useSidebarSection(NETWORK_SECTIONS.monitors);
  const openQuick = quickSection.setOpen;
  const openMonitors = monitorsSection.setOpen;
  // A search shows its matches: it opens each closed section it found
  // something in, as Automations opens its list.
  const setQuery = useCallback(
    (value: string) => {
      setFilterQuery(value);
      const q = value.trim();
      if (q === "") return;
      const { choices } = useSidebarSections.getState();
      const launcherFound = NETWORK_TOOL_QUICK_ACTIONS.some((action) =>
        itemMatchesQuery(action, launcherSearchFields, q)
      );
      const monitorFound = httpMonitors.some((m) => itemMatchesQuery(m, monitorSearchFields, q));
      if (launcherFound && !sectionOpen(choices, NETWORK_SECTIONS.quick, true)) openQuick(true);
      if (monitorFound && !sectionOpen(choices, NETWORK_SECTIONS.monitors, true))
        openMonitors(true);
    },
    [setFilterQuery, httpMonitors, openQuick, openMonitors]
  );

  // Enter in the search opens the top hit (#8576), in the order the sidebar
  // shows them: the first launcher shown, else the first monitor.
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  const openTopHit = useCallback(() => {
    const launcher = quickSection.open ? shownLaunchers[0] : undefined;
    const monitor = monitorsSection.open ? shownMonitors[0] : undefined;
    if (launcher) openNetworkDiagnosticTab(launcher.tool);
    else if (monitor) openMonitor(monitor.config.id);
  }, [
    quickSection.open,
    shownLaunchers,
    monitorsSection.open,
    shownMonitors,
    openNetworkDiagnosticTab,
  ]);

  // "New folder" shows its input at the top of Monitors, open and unfiltered.
  const monitorFolders = useAppStore((s) => s.httpMonitorFolders);
  const monitorFolderMenu = useMemo<ToolbarMenuEntry[]>(() => {
    const { httpMonitorFolderActions: actions } = useAppStore.getState();
    const setAll = (expanded: boolean) => {
      setFilterQuery("");
      actions.setExpanded(
        useAppStore.getState().httpMonitorFolders.map((f) => f.id),
        expanded
      );
    };
    return [
      {
        id: "new-folder",
        label: t("monitor.newFolder"),
        icon: <FolderPlus size={ICON_SIZE.sm} />,
        onSelect: () => {
          setFilterQuery("");
          openMonitors(true);
          useMonitorFolderRequest.getState().request();
        },
        // The name field opens once the menu has closed, or its focus return
        // would blur and so cancel it (#5323).
        afterClose: true,
        testId: "network-new-monitor-folder",
      },
      { type: "separator", id: "folder-tools-sep" },
      ...folderTreeMenuEntries({
        testIdPrefix: "network-monitors",
        hasFolders: monitorFolders.length > 0,
        onCollapseAll: () => setAll(false),
        onExpandAll: () => setAll(true),
        onSortByName: () => actions.sortByName(null),
      }),
    ];
  }, [monitorFolders.length, setFilterQuery, openMonitors]);

  const monitorsRef = useRef<HTMLDivElement>(null);
  /**
   * The one delete flow (#7909): confirm, then Undo (#6831); its checks go
   * only once the Undo window ends. Focus moves to the next row, the previous
   * one or the heading (#6850).
   */
  const monitorDelete = useMonitorDelete((monitor) => {
    if (monitorsRef.current) rescueMonitorFocus(monitorsRef.current, monitor.config.id);
  });

  return (
    <div className="network-sidebar" data-testid="network-tools-sidebar">
      {/* The shared header order (#8145): the toolbar, New monitor first. */}
      <SidebarToolbar
        aria-label="Network tools actions"
        actions={[
          {
            id: "new-monitor",
            label: "New monitor",
            icon: <Plus size={ICON_SIZE.sm} />,
            primary: true,
            onClick: () => openNewMonitor(),
            testId: "network-new-monitor",
          },
        ]}
        // New folder and the folder tools of Monitors (#9935), in the
        // toolbar's one "…", as every foldered list has them.
        menuEntries={monitorFolderMenu}
        overflowLabel={t("monitor.more")}
        overflowTestId="network-tools-more"
        data-testid="network-tools-toolbar"
      />
      {/* The one search, under the toolbar and above the sections (#8161).
          It filters everything under it, launchers and monitors (#8342). */}
      <SidebarSearch
        things="network tools"
        hasItems
        value={query}
        onValueChange={setQuery}
        matchCount={countLabel}
        countTestId="network-tools-search-count"
        nothingMatches={nothingMatches}
        noResultsTestId="network-tools-no-results"
        noResultsClearTestId="network-tools-clear-search"
        data-testid="network-tools-search"
        onActivateTopHit={openTopHit}
      />
      {/* Quick Actions: every tool's launcher, open ports included (#8342). */}
      <div
        className="network-sidebar__section"
        data-testid="network-quick-actions-section"
        hidden={launchersHidden}
      >
        <SidebarSectionHeader
          title="Quick actions"
          collapse={{
            expanded: quickSection.open,
            onToggle: quickSection.toggle,
            controls: QUICK_CONTENT_ID,
            testId: "network-quick-actions-toggle",
          }}
          data-testid="network-quick-actions-header"
        />
        {quickSection.open && (
          <div id={QUICK_CONTENT_ID}>
            {/* The palette offers the same list (#7089). */}
            {shownLaunchers.map((action) => (
              <QuickAction
                key={action.tool}
                label={action.label}
                tool={action.tool}
                searchHit={searchHit(launcherSearchFields(action), query)}
              />
            ))}
          </div>
        )}
      </div>

      <MonitorsSection
        httpMonitors={httpMonitors}
        shownMonitors={shownMonitors}
        nothingMatches={monitorsHidden}
        searching={searching}
        section={monitorsSection}
        sectionRef={monitorsRef}
        requestDelete={monitorDelete.request}
        hitOf={monitorHitOf}
      />

      {monitorDelete.dialog}
    </div>
  );
}
