import { useCallback, useRef } from "react";
import "@/components/ServiceListItem/ServiceListItem.css";
import "./NetworkTools.css";
import { Plus } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import type { HttpMonitorState } from "@/types/network";
import { SidebarSearch } from "@/components/ui";
import { useListFilter, type ListFilterFields } from "@/hooks/useListFilter";
import { useMonitorDelete, useShownMonitors } from "./monitorDelete";
import { rescueMonitorFocus } from "./monitorDeleteFocus";
import { openNewMonitor } from "./monitorShowRequest";
import { monitorRowName } from "./monitorRow";
import { MonitorsSection } from "./MonitorsSection";
import { QuickAction } from "./NetworkQuickAction";
import { LOCAL_CONTENT_ID, NETWORK_SECTIONS, QUICK_CONTENT_ID } from "./networkSidebarSections";
import { SidebarSectionHeader } from "@/components/Sidebar/SidebarSectionHeader";
import {
  sectionOpen,
  useSidebarSection,
  useSidebarSections,
} from "@/components/Sidebar/sidebarSections";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { NETWORK_TOOL_QUICK_ACTIONS } from "@/utils/networkToolActions";

/**
 * Searchable text of a monitor (#8161): the name its row shows and its web
 * address. Module-level so the shared list search's memo stays stable.
 */
const monitorSearchFields: ListFilterFields<HttpMonitorState> = (monitor) => [
  monitorRowName(monitor),
  monitor.config.url,
];

/**
 * Sidebar panel for the Network Tools activity bar entry.
 *
 * Shows quick-action launchers, running HTTP monitors, and local utilities.
 * The one sidebar search (#8161) finds monitors by name and web address; the
 * launchers are tools, not list items, and stay shown.
 */
export function NetworkToolsSidebar() {
  // A deleted monitor is gone from the list at once; Undo brings it back (#6831).
  const httpMonitors = useShownMonitors(useAppStore((s) => s.httpMonitors));
  // The one sidebar search (#8161), over the monitors in the user's order.
  const {
    query,
    setQuery: setFilterQuery,
    filtered: shownMonitors,
  } = useListFilter(httpMonitors, monitorSearchFields);
  // The search hid every monitor (#8175): Monitors, filtered to zero, hides.
  const nothingMatches = httpMonitors.length > 0 && shownMonitors.length === 0;
  // The three sections fold like every view's and keep their state in the one
  // sections store (#8162).
  const quickSection = useSidebarSection(NETWORK_SECTIONS.quick);
  const monitorsSection = useSidebarSection(NETWORK_SECTIONS.monitors);
  const localSection = useSidebarSection(NETWORK_SECTIONS.local);
  const openMonitors = monitorsSection.setOpen;
  // A search shows its matches: it opens a closed Monitors, as Automations does.
  const setQuery = useCallback(
    (value: string) => {
      setFilterQuery(value);
      const { choices } = useSidebarSections.getState();
      if (value.trim() !== "" && !sectionOpen(choices, NETWORK_SECTIONS.monitors, true))
        openMonitors(true);
    },
    [setFilterQuery, openMonitors]
  );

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
            onClick: openNewMonitor,
            testId: "network-new-monitor",
          },
        ]}
        data-testid="network-tools-toolbar"
      />
      {/* The one search, under the toolbar and above the sections (#8161). */}
      <SidebarSearch
        things="monitors"
        hasItems={httpMonitors.length > 0}
        value={query}
        onValueChange={setQuery}
        nothingMatches={nothingMatches}
        noResultsTestId="network-monitors-no-results"
        noResultsClearTestId="network-monitors-clear-search"
        data-testid="network-monitor-search"
      />
      {/* Quick Actions */}
      <div className="network-sidebar__section" data-testid="network-quick-actions-section">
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
            {NETWORK_TOOL_QUICK_ACTIONS.map(({ tool, label }) => (
              <QuickAction key={tool} label={label} tool={tool} />
            ))}
          </div>
        )}
      </div>

      <MonitorsSection
        httpMonitors={httpMonitors}
        shownMonitors={shownMonitors}
        nothingMatches={nothingMatches}
        section={monitorsSection}
        sectionRef={monitorsRef}
        requestDelete={monitorDelete.request}
      />

      {/* Local Utilities */}
      <div className="network-sidebar__section" data-testid="network-this-computer-section">
        <SidebarSectionHeader
          title="This computer"
          collapse={{
            expanded: localSection.open,
            onToggle: localSection.toggle,
            controls: LOCAL_CONTENT_ID,
            testId: "network-this-computer-toggle",
          }}
          data-testid="network-this-computer-header"
        />
        {localSection.open && (
          <div id={LOCAL_CONTENT_ID}>
            <QuickAction label="View open ports" tool="open-ports" />
          </div>
        )}
      </div>
      {monitorDelete.dialog}
    </div>
  );
}
